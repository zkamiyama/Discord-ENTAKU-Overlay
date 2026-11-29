import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('publisher', Path(__file__).resolve().parents[2] / 'scripts/publish-candidate.py')
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
SHA = 'a' * 40
VERSION = '0.1.0-rc.15'
TAG = f'v{VERSION}-main.{SHA}'
BODY = f'<!-- entaku-main-candidate:{SHA} -->'
ENV = {'GITHUB_EVENT_NAME':'push','GITHUB_REF':'refs/heads/main','GITHUB_REPOSITORY':'owner/repo','GITHUB_SHA':SHA,'GITHUB_RUN_ID':'123'}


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

    def write_package(self, sha=SHA):
        with zipfile.ZipFile(self.archive, 'w') as z:
            root = 'Discord-ENTAKU-Overlay/'
            z.writestr(root + 'BUILD-INFO.json', json.dumps(dict(sourceCommit=sha, version=VERSION, target='windows-x64-baseline', signed=False)))
            z.writestr(root + 'ENTAKU-Overlay.exe', b'MZexample')
        self.checksum.write_text(f'{p.digest(self.archive)}  {self.archive.name}\n')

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

    def test_wrong_event(self):
        with patch.dict(os.environ, {'GITHUB_EVENT_NAME':'pull_request','GITHUB_REF':'refs/heads/main'}, clear=True), patch.object(p,'gh') as gh:
            with self.assertRaisesRegex(RuntimeError,'MAIN_PUSH_REQUIRED'):
                p.publish()
            gh.assert_not_called()

    def test_wrong_tag(self):
        with patch.object(p, 'api', return_value=[{'ref':'refs/tags/tag','object':{'type':'commit','sha':'b'*40}}]) as api:
            with self.assertRaisesRegex(RuntimeError,'TAG_TARGET_MISMATCH'):
                p.ensure_tag('owner/repo','tag',SHA)
            self.assertEqual(api.call_count,1)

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

    def test_created_draft_response_is_used_without_waiting_for_release_listing(self):
        expected=p.verify_package(self.root,VERSION,SHA)
        complete_assets=[dict(name=name,state='uploaded',size=item['size'],digest=item['digest']) for name,item in expected.items()]
        with patch.dict(os.environ,ENV,clear=True), patch.object(p.subprocess,'check_output',return_value=SHA), patch.object(p.Path,'read_text',return_value=json.dumps({'version':VERSION})), patch.object(p,'verify_package',return_value=expected), patch.object(p,'matching_release',return_value=None) as lookup, patch.object(p,'api',side_effect=[release([]),release(complete_assets),release(complete_assets,False)]) as api, patch.object(p,'ensure_tag'), patch.object(p,'gh') as gh:
            p.publish()
            lookup.assert_called_once_with('owner/repo',TAG)
            self.assertEqual([c.args[0] for c in api.call_args_list],['repos/owner/repo/releases','repos/owner/repo/releases/123','repos/owner/repo/releases/123'])
            self.assertIn('POST',api.call_args_list[0].args)
            self.assertIn('draft=true',api.call_args_list[0].args)
            self.assertEqual([c.args[:2] for c in gh.call_args_list],[('release','upload'),('release','edit')])
            self.assertIn('--draft=false',gh.call_args_list[1].args)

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

    def test_existing_partial_draft_uploads_only_missing_asset(self):
        expected=p.verify_package(self.root,VERSION,SHA)
        assets=[dict(name=name,state='uploaded',size=item['size'],digest=item['digest']) for name,item in expected.items()]
        with patch.dict(os.environ,ENV,clear=True), patch.object(p.subprocess,'check_output',return_value=SHA), patch.object(p.Path,'read_text',return_value=json.dumps({'version':VERSION})), patch.object(p,'verify_package',return_value=expected), patch.object(p,'matching_release',return_value=release(assets[:1])), patch.object(p,'api',side_effect=[release(assets),release(assets,False)]) as api, patch.object(p,'ensure_tag'), patch.object(p,'gh') as gh:
            p.publish()
            self.assertEqual(gh.call_args_list[0].args,('release','upload',TAG,'--repo','owner/repo',str(self.checksum)))
            self.assertTrue(all(c.args[0]=='repos/owner/repo/releases/123' for c in api.call_args_list))
            self.assertTrue(all('--clobber' not in c.args for c in gh.call_args_list))

    def test_unrelated_release_is_rejected_before_tag_or_asset_mutation(self):
        unrelated=release([]);unrelated['body']='not our candidate'
        with patch.dict(os.environ,ENV,clear=True), patch.object(p.subprocess,'check_output',return_value=SHA), patch.object(p.Path,'read_text',return_value=json.dumps({'version':VERSION})), patch.object(p,'verify_package',return_value={}), patch.object(p,'matching_release',return_value=unrelated), patch.object(p,'ensure_tag') as tag, patch.object(p,'gh') as gh:
            with self.assertRaisesRegex(RuntimeError,'EXISTING_RELEASE_NOT_CANDIDATE'):
                p.publish()
            tag.assert_not_called();gh.assert_not_called()


if __name__ == '__main__':
    unittest.main()
