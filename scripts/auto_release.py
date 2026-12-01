"""Prepare a version-only source commit, then publish only after all CI jobs pass."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from release_package import api, gh, matching_release, require, verify_assets, verify_package

VERSION = re.compile(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)')
SHA = re.compile(r'[0-9a-f]{40}')
BUNDLE_REF = 'refs/heads/entaku-release-source'


def git(*args, raw=False, env=None):
    output = subprocess.check_output(['git', *args], text=True, encoding='utf-8', env=env)
    return output if raw else output.strip()


def version_tuple(value):
    require(isinstance(value, str) and VERSION.fullmatch(value), 'STABLE_VERSION_REQUIRED')
    return tuple(map(int, value.split('.')))


def version_at(sha):
    version = json.loads(git('show', sha + ':package.json', raw=True))['version']
    version_tuple(version)
    return version


def bumped_manifest(source, version):
    old = version_at(source)
    require(version_tuple(version) > version_tuple(old), 'VERSION_MUST_INCREASE')
    manifest = git('show', source + ':package.json', raw=True)
    updated, count = re.subn(r'("version"\s*:\s*")' + re.escape(old) + r'(")', lambda m: m[1] + version + m[2], manifest)
    require(count == 1 and json.loads(updated) == {**json.loads(manifest), 'version': version}, 'MANIFEST_DIFF_INVALID')
    return updated


def bump_message(source, version):
    return f'chore(release): v{version} [entaku-auto-release]\n\nSource: {source}'


def validate_build(source, build):
    require(SHA.fullmatch(source) and SHA.fullmatch(build), 'INVALID_SOURCE_SHA')
    version = version_at(build)
    if build != source:
        require(git('rev-list', '--parents', '-n', '1', build) == f'{build} {source}', 'RELEASE_PARENT_INVALID')
        require(git('diff', '--name-status', source, build) == 'M\tpackage.json', 'RELEASE_DIFF_INVALID')
        require(git('ls-tree', source, 'package.json').split()[0] == git('ls-tree', build, 'package.json').split()[0], 'RELEASE_FILE_MODE_INVALID')
        require(git('show', build + ':package.json', raw=True) == bumped_manifest(source, version), 'RELEASE_MANIFEST_INVALID')
        require(git('show', '-s', '--format=%B', build) == bump_message(source, version), 'RELEASE_MESSAGE_INVALID')
    return version


def make_build(source, version):
    require(git('rev-parse', 'HEAD') == source and not git('status', '--porcelain'), 'CLEAN_SOURCE_REQUIRED')
    Path('package.json').write_bytes(bumped_manifest(source, version).encode('utf-8'))
    git('add', '--', 'package.json')
    tree = git('write-tree')
    # Fixed metadata makes a rerun of the same source/version produce the same SHA.
    date = git('show', '-s', '--format=%cI', source)
    env = {**os.environ, 'GIT_AUTHOR_NAME': 'github-actions[bot]',
           'GIT_AUTHOR_EMAIL': '41898282+github-actions[bot]@users.noreply.github.com',
           'GIT_COMMITTER_NAME': 'github-actions[bot]',
           'GIT_COMMITTER_EMAIL': '41898282+github-actions[bot]@users.noreply.github.com',
           'GIT_AUTHOR_DATE': date, 'GIT_COMMITTER_DATE': date}
    build = git('-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', source, '-m', bump_message(source, version), env=env)
    require(validate_build(source, build) == version, 'PREPARED_VERSION_INVALID')
    return build


def main_head(repo):
    ref = api(f'repos/{repo}/git/ref/heads/main')
    sha = ref['object']['sha']
    require(ref['object']['type'] == 'commit' and SHA.fullmatch(sha), 'MAIN_REF_INVALID')
    return sha


def stable_refs(repo):
    refs = api(f'repos/{repo}/git/matching-refs/tags/v')
    result = {}
    for ref in refs:
        name = ref['ref']
        if name.startswith('refs/tags/v') and VERSION.fullmatch(name[len('refs/tags/v'):]):
            version = name[len('refs/tags/v'):]
            require(version not in result, 'DUPLICATE_VERSION_TAG')
            result[version] = ref['object']
    return result


def points_to(ref, sha):
    return bool(ref and ref['type'] == 'commit' and ref['sha'] == sha)


def next_version(current, refs):
    version = version_tuple(current)
    highest = max((version_tuple(v) for v in refs), default=(-1, 0, 0))
    if version > highest:
        # Respect an explicitly bumped but unused stable version.
        return current
    major, minor, patch = highest
    return f'{major}.{minor}.{patch + 1}'


def marker(sha):
    return f'<!-- entaku-auto-release:{sha} -->'


def require_formal(release, tag, sha):
    require(isinstance(release, dict) and type(release.get('id')) is int and release['id'] > 0
            and release.get('tag_name') == tag and release.get('prerelease') is False
            and marker(sha) in (release.get('body') or ''), 'EXISTING_RELEASE_NOT_AUTOMATIC')


def context():
    require(os.environ.get('GITHUB_EVENT_NAME') == 'push' and os.environ.get('GITHUB_REF') == 'refs/heads/main', 'MAIN_PUSH_REQUIRED')
    source = os.environ['GITHUB_SHA']
    require(SHA.fullmatch(source), 'INVALID_SOURCE_SHA')
    return os.environ['GITHUB_REPOSITORY'], source


def plan(repo, source):
    """Read-only remote operations. A stale run never reserves a new version."""
    current = main_head(repo)
    if current != source:
        # A prior publish may have pushed the version commit before creating its release.
        try:
            version = validate_build(source, current)
        except (RuntimeError, subprocess.CalledProcessError, KeyError, ValueError):
            print('Skipping release: main has advanced')
            return None
    else:
        version = version_at(source)
    refs = stable_refs(repo)
    existing = refs.get(version)
    if points_to(existing, current):
        release = matching_release(repo, 'v' + version)
        if release is not None:
            if not release['draft'] and not release['prerelease']:
                print('Skipping release: this commit already has a formal release')
                return None
            require_formal(release, 'v' + version, current)
        require(all(version_tuple(v) <= version_tuple(version) for v in refs), 'NEWER_VERSION_RESERVED')
        return current, version
    if current != source:
        # Our atomic main/tag push should never leave only half the refs behind.
        raise RuntimeError('RELEASE_RESERVATION_INCOMPLETE')
    wanted = next_version(version, refs)
    return (source if wanted == version else make_build(source, wanted)), wanted


def prepare():
    repo, source = context()
    require(git('rev-parse', 'HEAD') == source and not git('status', '--porcelain'), 'CLEAN_SOURCE_REQUIRED')
    result = plan(repo, source)
    values = {'publish': 'false', 'bundle': 'false', 'build_sha': source, 'version': version_at(source)}
    if result is not None:
        build, version = result
        values.update(publish='true', build_sha=build, version=version)
        if build != source:
            git('update-ref', BUNDLE_REF, build)
            path = Path(os.environ['RUNNER_TEMP']) / 'entaku-release-source.bundle'
            git('bundle', 'create', str(path), BUNDLE_REF, '^' + source)
            git('bundle', 'verify', str(path))
            values['bundle'] = 'true'
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
        for key, value in values.items():
            output.write(f'{key}={value}\n')
    print(f'Prepared {values["version"]} ({values["build_sha"]}); publish={values["publish"]}')


def verify_reservation(repo, build, version):
    require(main_head(repo) == build, 'MAIN_ADVANCED_BEFORE_PUBLICATION')
    refs = stable_refs(repo)
    require(points_to(refs.get(version), build), 'TAG_TARGET_MISMATCH')
    require(all(version_tuple(v) <= version_tuple(version) for v in refs), 'NEWER_VERSION_RESERVED')


def publish_release(repo, source, build, version, directory):
    """The sole remote write path; called only by the final successful CI job."""
    require(git('rev-parse', 'HEAD') == build and not git('status', '--porcelain'), 'CLEAN_SOURCE_REQUIRED')
    require(validate_build(source, build) == version, 'RELEASE_VERSION_MISMATCH')
    expected = verify_package(directory, version, build)
    tag = 'v' + version
    if main_head(repo) not in (source, build):
        print('Skipping release: main has advanced')
        return False
    refs = stable_refs(repo)
    require(not refs.get(version) or points_to(refs[version], build), 'TAG_TARGET_MISMATCH')
    require(all(version_tuple(v) <= version_tuple(version) for v in refs), 'NEWER_VERSION_RESERVED')
    release = matching_release(repo, tag)
    if release is not None:
        require_formal(release, tag, build)
        if not release['draft']:
            verify_reservation(repo, build, version)
            # Rebuilt ZIPs may differ. Verify the originally published bytes.
            with tempfile.TemporaryDirectory() as temporary:
                gh('release', 'download', tag, '--repo', repo, '--dir', temporary, '--pattern', '*')
                original = verify_package(Path(temporary), version, build)
                verify_assets(release, original, complete=True)
            print('Already published and verified: ' + release['html_url'])
            return True
    # An atomic non-force push reserves both refs, or neither. The workflow token
    # does not trigger another push workflow; no PAT or skip-CI message is needed.
    git('push', '--atomic', 'origin', f'{build}:refs/heads/main', f'{build}:refs/tags/{tag}')
    verify_reservation(repo, build, version)
    if release is None:
        notes = (f'{marker(build)}\nmainのCIで検証したWindows x64配布物です。\n\n'
                 f'ソースコミット: {build}\nCI対象の親コミット（バージョン変更前）: {source}\n'
                 f'CI: https://github.com/{repo}/actions/runs/{os.environ["GITHUB_RUN_ID"]}\n\n'
                 '更新前にENTAKUを終了し、data/をバックアップしてください。ZIPを展開し '
                 'Start-Demo.cmd または Start-Live.cmd を起動してください。Bun / Node.jsの別途インストールは不要です。\n\n'
                 '未署名です。Discord・OBS実機での受け入れ試験、長時間配信、StreamKit互換認証の配布条件は未確認です。'
                 '配信前にデモとプレビューで確認してください。\n')
        release = api(f'repos/{repo}/releases', '-X', 'POST', '-f', f'tag_name={tag}', '-f', f'target_commitish={build}',
                      '-F', 'draft=true', '-F', 'prerelease=false', '-f', 'make_latest=false',
                      '-F', 'generate_release_notes=true', '-f', f'name=ENTAKU Overlay {tag}', '-f', f'body={notes}')
    require_formal(release, tag, build)
    require(release['draft'], 'RELEASE_DRAFT_REQUIRED')
    endpoint = f'repos/{repo}/releases/{release["id"]}'
    uploaded = verify_assets(release, expected, complete=False)
    missing = [str(item['path']) for name, item in expected.items() if name not in uploaded]
    if missing:
        gh('release', 'upload', tag, '--repo', repo, *missing)
    release = api(endpoint)
    require_formal(release, tag, build)
    require(release['draft'], 'RELEASE_DRAFT_REQUIRED')
    verify_assets(release, expected, complete=True)
    verify_reservation(repo, build, version)
    gh('release', 'edit', tag, '--repo', repo, '--draft=false', '--prerelease=false', '--latest', '--verify-tag')
    release = api(endpoint)
    require_formal(release, tag, build)
    require(not release['draft'], 'PUBLICATION_NOT_CONFIRMED')
    verify_assets(release, expected, complete=True)
    require(api(f'repos/{repo}/releases/latest')['id'] == release['id'], 'LATEST_RELEASE_NOT_CONFIRMED')
    print('Published and verified: ' + release['html_url'])
    return True


def publish():
    repo, source = context()
    build, version = os.environ['RELEASE_SHA'], os.environ['RELEASE_VERSION']
    require(SHA.fullmatch(build), 'INVALID_RELEASE_SHA')
    version_tuple(version)
    if publish_release(repo, source, build, version, Path(os.environ['RELEASE_DIST'])):
        api(f'repos/{repo}/statuses/{build}', '-X', 'POST', '-f', 'state=success',
            '-f', 'context=CI / verified release source', '-f', 'description=All CI checks and Windows release verification passed',
            '-f', f'target_url=https://github.com/{repo}/actions/runs/{os.environ["GITHUB_RUN_ID"]}')


if __name__ == '__main__':
    require(len(sys.argv) == 2 and sys.argv[1] in ('prepare', 'publish'), 'COMMAND_REQUIRED')
    {'prepare': prepare, 'publish': publish}[sys.argv[1]]()
