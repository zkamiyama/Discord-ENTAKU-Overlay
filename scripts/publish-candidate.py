"""Publish a verified Windows package from the successful main CI run only."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def gh(*args):
    return subprocess.check_output(['gh', *args], text=True).strip()


def api(path, *args):
    return json.loads(gh('api', path, *args))


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def verify_package(directory, version, sha):
    filename = f'Discord-ENTAKU-Overlay-{version}-windows-x64.zip'
    archive = directory / filename
    checksum = directory / (filename + '.sha256')
    require(archive.is_file() and checksum.is_file(), 'PACKAGE_MISSING')
    require(checksum.read_text(encoding='utf-8').strip() == f'{digest(archive)}  {filename}', 'PACKAGE_HASH_MISMATCH')
    layout = json.loads(Path(__file__).with_name('windows-package-layout.json').read_text(encoding='utf-8'))
    root = layout['root']
    expected = {root + name for name in [*layout['copied'], *layout['generated']]}
    with zipfile.ZipFile(archive) as zipped:
        entries = zipped.infolist()
        names = {item.filename for item in entries}
        require(len(entries) == len(names) and names == expected, 'PACKAGE_LAYOUT_INVALID')
        require(all(0 < item.file_size <= 256 * 1024 * 1024 for item in entries) and
                sum(item.file_size for item in entries) <= 512 * 1024 * 1024, 'PACKAGE_EXPANSION_REJECTED')
        manifest_name = root + 'SHA256SUMS.txt'
        checked = set()
        for line in zipped.read(manifest_name).decode('utf-8').splitlines():
            match = re.fullmatch(r'([0-9a-f]{64})  (.+)', line)
            require(match is not None, 'PACKAGE_MANIFEST_INVALID')
            wanted, name = match.groups()
            path = root + name
            require(path in expected and path != manifest_name and path not in checked, 'PACKAGE_MANIFEST_INVALID')
            with zipped.open(path) as stream:
                require(hashlib.file_digest(stream, 'sha256').hexdigest() == wanted, 'PACKAGE_CONTENT_HASH_MISMATCH')
            checked.add(path)
        require(checked == expected - {manifest_name}, 'PACKAGE_MANIFEST_INCOMPLETE')
        info = json.loads(zipped.read(root + 'BUILD-INFO.json'))
        require(info['sourceCommit'] == sha and info['version'] == version and info['target'] == 'windows-x64-baseline' and info['signed'] is False, 'PACKAGE_BUILD_INFO_INVALID')
        with zipped.open(root + 'ENTAKU-Overlay.exe') as executable:
            require(executable.read(2) == b'MZ', 'PACKAGE_EXE_INVALID')
    return {path.name: {'path': path, 'size': path.stat().st_size, 'digest': 'sha256:' + digest(path)} for path in (archive, checksum)}


def matching_release(repo, tag):
    # Drafts have a pending tag. Resolve it like gh's FetchRelease does: GraphQL
    # provides the database ID, then REST returns the complete release object.
    owner, name = repo.split('/', 1)
    query = ('query($owner:String!,$name:String!,$tag:String!){'
             'repository(owner:$owner,name:$name){release(tagName:$tag){databaseId}}}')
    result = api('graphql', '-f', f'query={query}', '-f', f'owner={owner}', '-f', f'name={name}', '-f', f'tag={tag}')
    require(not result.get('errors') and isinstance(result.get('data'), dict) and
            isinstance(result['data'].get('repository'), dict), 'RELEASE_LOOKUP_FAILED')
    found = result['data']['repository']['release']
    if found is None:
        return None
    release_id = found.get('databaseId')
    require(type(release_id) is int and release_id > 0, 'RELEASE_LOOKUP_FAILED')
    release = api(f'repos/{repo}/releases/{release_id}')
    require(release['tag_name'] == tag, 'RELEASE_TAG_MISMATCH')
    return release


def require_candidate(release, tag, sha):
    require(isinstance(release, dict) and type(release.get('id')) is int and release['id'] > 0 and
            release.get('tag_name') == tag and release.get('prerelease') is True and
            f'<!-- entaku-main-candidate:{sha} -->' in (release.get('body') or ''), 'EXISTING_RELEASE_NOT_CANDIDATE')


def ensure_tag(repo, tag, sha):
    endpoint = f'repos/{repo}/git/matching-refs/tags/{tag}'
    ref = f'refs/tags/{tag}'
    matches = [item for item in api(endpoint) if item['ref'] == ref]
    if not matches:
        api(f'repos/{repo}/git/refs', '-X', 'POST', '-f', f'ref={ref}', '-f', f'sha={sha}')
        matches = [item for item in api(endpoint) if item['ref'] == ref]
    require(len(matches) == 1 and matches[0]['object']['type'] == 'commit' and matches[0]['object']['sha'] == sha, 'TAG_TARGET_MISMATCH')


def verify_assets(release, expected, complete):
    assets = release['assets']
    names = {asset['name'] for asset in assets}
    require(len(names) == len(assets) and names <= expected.keys(), 'UNEXPECTED_RELEASE_ASSETS')
    require(not complete or names == expected.keys(), 'INCOMPLETE_RELEASE_ASSETS')
    for asset in assets:
        wanted = expected[asset['name']]
        require(asset['state'] == 'uploaded' and asset['size'] == wanted['size'] and asset.get('digest') == wanted['digest'], 'RELEASE_ASSET_MISMATCH')
    return names


def publish():
    require(os.environ.get('GITHUB_EVENT_NAME') == 'push' and os.environ.get('GITHUB_REF') == 'refs/heads/main', 'MAIN_PUSH_REQUIRED')
    repo = os.environ['GITHUB_REPOSITORY']
    sha = os.environ['GITHUB_SHA']
    require(re.fullmatch(r'[0-9a-f]{40}', sha) and subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip() == sha, 'SOURCE_COMMIT_MISMATCH')
    version = json.loads(Path('package.json').read_text(encoding='utf-8'))['version']
    require(re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?', version), 'INVALID_VERSION')
    tag = f'v{version}-main.{sha}'
    expected = verify_package(Path('dist'), version, sha)
    release = matching_release(repo, tag)
    if release is not None:
        require_candidate(release, tag, sha)
    ensure_tag(repo, tag, sha)
    if release is not None and not release['draft']:
        require({asset['name'] for asset in release['assets']} == expected.keys(), 'UNEXPECTED_RELEASE_ASSETS')
        # A rebuilt ZIP may have different timestamps. Verify the original bytes instead.
        with tempfile.TemporaryDirectory() as temporary:
            gh('release', 'download', tag, '--repo', repo, '--dir', temporary, '--pattern', '*')
            original = verify_package(Path(temporary), version, sha)
            verify_assets(release, original, complete=True)
        print(f'Already published and verified: {release["html_url"]}')
        return
    if release is None:
        notes = (f'<!-- entaku-main-candidate:{sha} -->\n自動生成の開発版（プレリリース）。\n\nコミット: {sha}\n'
                 f'CI: https://github.com/{repo}/actions/runs/{os.environ["GITHUB_RUN_ID"]}\n\n'
                 'Windows x64用。ZIPを展開し Start-Demo.cmd または Start-Live.cmd を起動してください。'
                 'Bun / Node.jsの別途インストールは不要です。ソースコードはこのタグのSource codeから取得できます。\n\n'
                 '未署名です。Discord・OBS実機での受け入れ試験、長時間配信、StreamKit互換認証の配布条件は未確認です。'
                 '配信前にデモとプレビューで確認してください。更新前にdata/をバックアップしてください。\n')
        # Keep the ID returned by creation. A newly created draft need not be
        # visible in the repository's release listing immediately afterwards.
        release = api(f'repos/{repo}/releases', '-X', 'POST', '-f', f'tag_name={tag}', '-f', f'target_commitish={sha}',
                      '-F', 'draft=true', '-F', 'prerelease=true', '-f', 'make_latest=false',
                      '-f', f'name=ENTAKU Overlay {version} (main {sha[:12]})', '-f', f'body={notes}')
    require_candidate(release, tag, sha)
    require(release is not None and release['draft'] and release['prerelease'], 'CANDIDATE_DRAFT_REQUIRED')
    release_id = release['id']
    uploaded = verify_assets(release, expected, complete=False)
    missing = [str(item['path']) for name, item in expected.items() if name not in uploaded]
    if missing:
        gh('release', 'upload', tag, '--repo', repo, *missing)
    release = api(f'repos/{repo}/releases/{release_id}')
    require_candidate(release, tag, sha)
    require(release is not None and release['draft'] and release['prerelease'], 'CANDIDATE_DRAFT_REQUIRED')
    verify_assets(release, expected, complete=True)
    ensure_tag(repo, tag, sha)
    gh('release', 'edit', tag, '--repo', repo, '--draft=false', '--prerelease', '--latest=false', '--verify-tag')
    release = api(f'repos/{repo}/releases/{release_id}')
    require_candidate(release, tag, sha)
    require(release is not None and not release['draft'] and release['prerelease'], 'PUBLICATION_NOT_CONFIRMED')
    verify_assets(release, expected, complete=True)
    print(f'Published and verified: {release["html_url"]}')


if __name__ == '__main__':
    publish()
