import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('publisher', Path(__file__).resolve().parents[2] / 'scripts/release_package.py')
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
SHA = 'a' * 40
VERSION = '0.1.0-rc.15'
TAG = f'v{VERSION}-main.{SHA}'
BODY = f'<!-- entaku-main-candidate:{SHA} -->'


def release(assets, draft=True, **fields):
    return dict(id=123, tag_name=TAG, body=BODY, draft=draft, prerelease=True, assets=assets,
                html_url='https://example.invalid/release', **fields)


class PublisherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.archive = self.root / f'Discord-ENTAKU-Overlay-{VERSION}-windows-x64.zip'
        self.checksum = self.root / (self.archive.name + '.sha256')
        self.write_package()

    def write_package(self, sha=SHA, extra=None, omit=None, duplicate=None):
        layout = json.loads(Path(p.__file__).with_name('windows-package-layout.json').read_text(encoding='utf-8'))
        root = layout['root']
        files = {name: b'test file' for name in layout['copied']}
        files['BUILD-INFO.json'] = json.dumps(dict(sourceCommit=sha, version=VERSION, target='windows-x64-baseline', signed=False, releaseStage='candidate')).encode()
        files['ENTAKU-Overlay.exe'] = b'MZexample'
        if extra:
            files[extra] = b'unexpected'
        if omit:
            del files[omit]
        manifest = ''.join(f'{hashlib.sha256(data).hexdigest()}  {name}\n' for name, data in files.items())
        with zipfile.ZipFile(self.archive, 'w') as z:
            for name, data in files.items():
                z.writestr(root + name, data)
            z.writestr(root + 'SHA256SUMS.txt', manifest)
            if duplicate:
                z.writestr(root + duplicate, files[duplicate])
        self.checksum.write_text(f'{p.digest(self.archive)}  {self.archive.name}\n')

    def test_extra_or_missing_file_even_with_valid_checksums(self):
        for kwargs in ({'extra':'source/src/cli.ts'}, {'extra':'data/settings.sqlite'}, {'extra':'START-HERE.md'}, {'omit':'LICENSE'}):
            with self.subTest(kwargs=kwargs):
                self.write_package(**kwargs)
                with self.assertRaisesRegex(RuntimeError, 'PACKAGE_LAYOUT_INVALID'):
                    p.verify_package(self.root, VERSION, SHA)

    def test_duplicate_zip_entry(self):
        with self.assertWarns(UserWarning):
            self.write_package(duplicate='LICENSE')
        with self.assertRaisesRegex(RuntimeError, 'PACKAGE_LAYOUT_INVALID'):
            p.verify_package(self.root, VERSION, SHA)

    def test_wrong_internal_hash_even_with_correct_external_hash(self):
        with zipfile.ZipFile(self.archive) as z:
            entries = {name: z.read(name) for name in z.namelist()}
        entries['Discord-ENTAKU-Overlay/LICENSE'] = b'changed'
        with zipfile.ZipFile(self.archive, 'w') as z:
            for name, data in entries.items():
                z.writestr(name, data)
        self.checksum.write_text(f'{p.digest(self.archive)}  {self.archive.name}\n')
        with self.assertRaisesRegex(RuntimeError, 'PACKAGE_CONTENT_HASH_MISMATCH'):
            p.verify_package(self.root, VERSION, SHA)

    def test_valid_package(self):
        self.assertEqual(set(p.verify_package(self.root, VERSION, SHA)), {self.archive.name, self.checksum.name})

    def test_bad_checksum(self):
        self.checksum.write_text('bad')
        with self.assertRaisesRegex(RuntimeError, 'PACKAGE_HASH_MISMATCH'):
            p.verify_package(self.root, VERSION, SHA)

    def test_wrong_source_even_with_valid_hash(self):
        self.write_package('b' * 40)
        with self.assertRaisesRegex(RuntimeError, 'PACKAGE_BUILD_INFO_INVALID'):
            p.verify_package(self.root, VERSION, SHA)

    def test_partial_draft_only_matching_files(self):
        expected=p.verify_package(self.root,VERSION,SHA)
        item=expected[self.archive.name]
        release={'assets':[dict(name=self.archive.name,state='uploaded',size=item['size'],digest=item['digest'])]}
        self.assertEqual(p.verify_assets(release,expected,False),{self.archive.name})
        with self.assertRaisesRegex(RuntimeError,'INCOMPLETE_RELEASE_ASSETS'):
            p.verify_assets(release,expected,True)
        release['assets'][0]['digest']='sha256:bad'
        with self.assertRaisesRegex(RuntimeError,'RELEASE_ASSET_MISMATCH'):
            p.verify_assets(release,expected,False)

    def test_draft_lookup_resolves_pending_tag_to_id(self):
        draft=release([])
        with patch.object(p,'api',side_effect=[{'data':{'repository':{'release':{'databaseId':123}}}},draft]) as api:
            self.assertEqual(p.matching_release('owner/repo',TAG),draft)
            self.assertEqual(api.call_args_list[0].args[0],'graphql')
            self.assertIn(f'tag={TAG}',api.call_args_list[0].args)
            self.assertEqual(api.call_args_list[1].args,('repos/owner/repo/releases/123',))

    def test_failed_lookup_is_not_treated_as_an_absent_release(self):
        with patch.object(p,'api',return_value={'errors':[{'message':'denied'}],'data':None}):
            with self.assertRaisesRegex(RuntimeError,'RELEASE_LOOKUP_FAILED'):
                p.matching_release('owner/repo',TAG)
        with patch.object(p,'api',return_value={'data':{'repository':{'release':None}}}):
            self.assertIsNone(p.matching_release('owner/repo',TAG))



if __name__ == '__main__':
    unittest.main()
