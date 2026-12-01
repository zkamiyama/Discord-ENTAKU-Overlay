import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import auto_release as a

REPO = 'owner/repo'
VERSION = '0.1.10'
TAG = 'v' + VERSION


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        # Detached maintenance can still write objects while TemporaryDirectory
        # is being removed. A fixture-only global file also reaches local
        # receive-pack, which drops per-command GIT_CONFIG_COUNT overrides.
        config = self.root / 'gitconfig'
        config.write_text('[gc]\n\tauto = 0\n\tautoDetach = false\n'
                          '[maintenance]\n\tauto = false\n\tautoDetach = false\n')
        self.enterContext(patch.dict(os.environ, {'GIT_CONFIG_GLOBAL': str(config)}))
        self.work = self.root / 'work'
        self.remote = self.root / 'remote.git'
        subprocess.run(['git', 'init', '-q', '-b', 'main', str(self.work)], check=True)
        subprocess.run(['git', 'init', '-q', '--bare', str(self.remote)], check=True)
        cwd = Path.cwd()
        self.addCleanup(os.chdir, cwd)
        os.chdir(self.work)
        a.git('config', 'user.name', 'Release test')
        a.git('config', 'user.email', 'test@example.invalid')
        Path('package.json').write_text('{\n  "name": "test",\n  "version": "0.1.9"\n}\n')
        Path('app.txt').write_text('application')
        a.git('add', '.')
        a.git('commit', '-qm', 'source')
        self.source = a.git('rev-parse', 'HEAD')
        a.git('remote', 'add', 'origin', str(self.remote))
        a.git('push', '-q', 'origin', 'main')
        self.expected = {
            'package.zip': {'path': self.root / 'package.zip', 'size': 42, 'digest': 'sha256:abc'},
            'package.zip.sha256': {'path': self.root / 'package.zip.sha256', 'size': 12, 'digest': 'sha256:def'},
        }
        self.assets = [dict(name=name, state='uploaded', size=item['size'], digest=item['digest'])
                       for name, item in self.expected.items()]
        self.addCleanup(patch.stopall)
        patch.object(a, 'main_head', side_effect=lambda _: self.remote_git('rev-parse', 'refs/heads/main')).start()
        patch.object(a, 'stable_refs', side_effect=lambda _: self.remote_refs()).start()
        patch.dict(os.environ, {'GITHUB_RUN_ID': '123'}).start()

    def remote_git(self, *args):
        return a.git('--git-dir=' + str(self.remote), *args)

    def remote_refs(self):
        result = {}
        for line in self.remote_git('for-each-ref', '--format=%(refname) %(objectname) %(objecttype)', 'refs/tags').splitlines():
            name, sha, kind = line.split()
            version = name.removeprefix('refs/tags/v')
            if a.VERSION.fullmatch(version):
                result[version] = dict(sha=sha, type=kind)
        return result

    def build(self):
        sha = a.make_build(self.source, VERSION)
        a.git('checkout', '--detach', sha)
        return sha

    def release(self, build, assets=(), draft=True):
        return dict(id=1, tag_name=TAG, prerelease=False, draft=draft,
                    body=a.marker(build), assets=list(assets), html_url='https://example.invalid/release')

    def test_versions_are_compared_numerically_and_manual_bump_is_respected(self):
        self.assertEqual(a.next_version('0.1.9', {'0.1.9': {}, '0.1.10': {}}), '0.1.11')
        self.assertEqual(a.next_version('0.2.0', {'0.1.99': {}}), '0.2.0')
        self.assertEqual(a.next_version('0.1.9', {}), '0.1.9')
        with self.assertRaisesRegex(RuntimeError, 'STABLE_VERSION_REQUIRED'):
            a.next_version('0.1.9-rc.1', {})

    def test_commit_is_deterministic_and_only_changes_manifest_version(self):
        first = a.make_build(self.source, VERSION)
        self.assertEqual(a.validate_build(self.source, first), VERSION)
        self.assertEqual(a.git('rev-parse', 'HEAD'), self.source)
        a.git('reset', '--hard', self.source)
        second = a.make_build(self.source, VERSION)
        self.assertEqual(first, second)
        self.assertEqual(self.remote_git('rev-parse', 'refs/heads/main'), self.source)
        self.assertEqual(self.remote_refs(), {})

    def test_bundle_roundtrip_into_shallow_ci_checkout(self):
        build = a.make_build(self.source, VERSION)
        bundle = self.root / 'source.bundle'
        a.git('update-ref', a.BUNDLE_REF, build)
        a.git('bundle', 'create', str(bundle), a.BUNDLE_REF, '^' + self.source)
        checkout = self.root / 'ci'
        subprocess.run(['git', 'clone', '-q', '--depth', '1', '--branch', 'main',
                        self.work.as_uri(), str(checkout)], check=True)
        os.chdir(checkout)
        a.git('bundle', 'verify', str(bundle))
        a.git('fetch', '--no-tags', str(bundle), a.BUNDLE_REF)
        self.assertEqual(a.git('rev-parse', 'FETCH_HEAD'), build)
        a.git('checkout', '--detach', build)
        self.assertEqual(a.git('status', '--porcelain'), '')
        self.assertEqual(a.validate_build(self.source, build), VERSION)
        self.assertEqual(json.loads(Path('package.json').read_text())['version'], VERSION)

    def test_invalid_build_with_code_change_is_rejected(self):
        Path('app.txt').write_text('different')
        a.git('add', 'app.txt')
        a.git('commit', '-qm', a.bump_message(self.source, VERSION))
        with self.assertRaisesRegex(RuntimeError, 'RELEASE_DIFF_INVALID'):
            a.validate_build(self.source, a.git('rev-parse', 'HEAD'))

    def test_main_plan_skips_already_published_commit(self):
        a.git('push', '-q', 'origin', self.source + ':refs/tags/v0.1.9')
        with patch.object(a, 'matching_release', return_value={'draft':False, 'prerelease':False}):
            self.assertIsNone(a.plan(REPO, self.source))

    def test_main_plan_resumes_reserved_version_commit(self):
        build = self.build()
        a.git('push', '-q', '--atomic', 'origin', build + ':refs/heads/main', build + ':refs/tags/' + TAG)
        a.git('checkout', '--detach', self.source)
        with patch.object(a, 'matching_release', return_value=self.release(build)):
            self.assertEqual(a.plan(REPO, self.source), (build, VERSION))

    def test_main_plan_skips_stale_nonrelease_commit(self):
        Path('app.txt').write_text('new')
        a.git('add', '.')
        a.git('commit', '-qm', 'new')
        a.git('push', '-q', 'origin', 'main')
        self.assertIsNone(a.plan(REPO, self.source))

    def test_non_main_events_cannot_prepare_or_publish(self):
        for event, ref in [('pull_request','refs/heads/main'), ('push','refs/heads/other'),
                           ('workflow_dispatch','refs/heads/main')]:
            with self.subTest(event=event, ref=ref), patch.dict(os.environ, {'GITHUB_EVENT_NAME':event, 'GITHUB_REF':ref}):
                with self.assertRaisesRegex(RuntimeError, 'MAIN_PUSH_REQUIRED'):
                    a.prepare()
                with self.assertRaisesRegex(RuntimeError, 'MAIN_PUSH_REQUIRED'):
                    a.publish()

    def test_publish_verifies_and_reserves_exact_commit_then_uploads(self):
        build = self.build()
        draft = self.release(build)
        complete = self.release(build, self.assets)
        published = self.release(build, self.assets, draft=False)
        with patch.object(a, 'verify_package', return_value=self.expected), \
             patch.object(a, 'matching_release', return_value=None), \
             patch.object(a, 'api', side_effect=[draft, complete, published, published]) as api, \
             patch.object(a, 'gh') as gh:
            self.assertTrue(a.publish_release(REPO, self.source, build, VERSION, self.root))
            self.assertIn('prerelease=false', api.call_args_list[0].args)
            self.assertIn('draft=true', api.call_args_list[0].args)
            self.assertEqual([call.args[:2] for call in gh.call_args_list], [('release','upload'), ('release','edit')])
            self.assertIn('--latest', gh.call_args_list[-1].args)
        self.assertEqual(self.remote_git('rev-parse', 'refs/heads/main'), build)
        self.assertEqual(self.remote_refs()[VERSION]['sha'], build)

    def test_publish_rejects_bad_package_before_remote_writes(self):
        build = self.build()
        with patch.object(a, 'verify_package', side_effect=RuntimeError('BAD_PACKAGE')), \
             patch.object(a, 'matching_release') as lookup:
            with self.assertRaisesRegex(RuntimeError, 'BAD_PACKAGE'):
                a.publish_release(REPO, self.source, build, VERSION, self.root)
            lookup.assert_not_called()
        self.assertEqual(self.remote_git('rev-parse', 'refs/heads/main'), self.source)
        self.assertEqual(self.remote_refs(), {})

    def test_publish_rejects_collision_without_overwriting(self):
        build = self.build()
        a.git('push', '-q', 'origin', self.source + ':refs/tags/' + TAG)
        with patch.object(a, 'verify_package', return_value=self.expected), patch.object(a, 'matching_release') as lookup:
            with self.assertRaisesRegex(RuntimeError, 'TAG_TARGET_MISMATCH'):
                a.publish_release(REPO, self.source, build, VERSION, self.root)
            lookup.assert_not_called()
        self.assertEqual(self.remote_refs()[VERSION]['sha'], self.source)
        self.assertEqual(self.remote_git('rev-parse', 'refs/heads/main'), self.source)

    def test_atomic_push_rejects_main_advance_without_creating_tag(self):
        build = self.build()
        other = self.root / 'other'
        subprocess.run(['git', 'clone', '-q', '--branch', 'main', str(self.remote), str(other)], check=True)
        subprocess.run(['git','-C',str(other),'config','user.email','other@example.invalid'], check=True)
        subprocess.run(['git','-C',str(other),'config','user.name','Other'], check=True)
        (other/'app.txt').write_text('new code')
        subprocess.run(['git','-C',str(other),'commit','-qam','competing commit'], check=True)
        def advance(*_):
            subprocess.run(['git','-C',str(other),'push','-q','origin','main'], check=True)
            return None
        with patch.object(a, 'verify_package', return_value=self.expected), \
             patch.object(a, 'matching_release', side_effect=advance), patch.object(a, 'api') as api:
            with self.assertRaises(subprocess.CalledProcessError):
                a.publish_release(REPO, self.source, build, VERSION, self.root)
            api.assert_not_called()
        self.assertEqual(self.remote_refs(), {})
        self.assertNotEqual(self.remote_git('rev-parse','refs/heads/main'), build)

    def test_partial_draft_only_uploads_missing_asset(self):
        build = self.build()
        a.git('push', '-q', '--atomic', 'origin', build + ':refs/heads/main', build + ':refs/tags/' + TAG)
        partial = self.release(build, self.assets[:1])
        complete = self.release(build, self.assets)
        published = self.release(build, self.assets, draft=False)
        with patch.object(a, 'verify_package', return_value=self.expected), \
             patch.object(a, 'matching_release', return_value=partial), \
             patch.object(a, 'api', side_effect=[complete, published, published]), patch.object(a, 'gh') as gh:
            self.assertTrue(a.publish_release(REPO, self.source, build, VERSION, self.root))
            self.assertEqual(gh.call_args_list[0].args, ('release','upload',TAG,'--repo',REPO,str(self.root/'package.zip.sha256')))
            self.assertNotIn('--clobber', gh.call_args_list[0].args)

    def test_existing_published_release_is_not_replaced(self):
        build = self.build()
        a.git('push', '-q', '--atomic', 'origin', build + ':refs/heads/main', build + ':refs/tags/' + TAG)
        with patch.object(a, 'verify_package', return_value=self.expected) as verify, \
             patch.object(a, 'matching_release', return_value=self.release(build, self.assets, draft=False)), \
             patch.object(a, 'api') as api, patch.object(a, 'gh') as gh:
            self.assertTrue(a.publish_release(REPO, self.source, build, VERSION, self.root))
            self.assertEqual(verify.call_count, 2)
            self.assertEqual(gh.call_args.args[:2], ('release','download'))
            api.assert_not_called()


if __name__ == '__main__':
    unittest.main()
