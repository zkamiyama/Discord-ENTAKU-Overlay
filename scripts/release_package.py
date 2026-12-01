"""Shared verification of Windows release archives and GitHub release metadata."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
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
        require(info.get('releaseStage') == ('candidate' if '-' in version else 'stable'), 'PACKAGE_RELEASE_STAGE_INVALID')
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


def verify_assets(release, expected, complete):
    assets = release['assets']
    names = {asset['name'] for asset in assets}
    require(len(names) == len(assets) and names <= expected.keys(), 'UNEXPECTED_RELEASE_ASSETS')
    require(not complete or names == expected.keys(), 'INCOMPLETE_RELEASE_ASSETS')
    for asset in assets:
        wanted = expected[asset['name']]
        require(asset['state'] == 'uploaded' and asset['size'] == wanted['size'] and asset.get('digest') == wanted['digest'], 'RELEASE_ASSET_MISMATCH')
    return names

