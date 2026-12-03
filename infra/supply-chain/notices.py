"""Resolve Git-pinned notice inputs; never infer legal text from a declaration."""
import hashlib
from pathlib import PurePosixPath
import re
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def sha(data):
    return hashlib.sha256(data).hexdigest()


def npm_pins(document):
    if document['version'] != 1:
        raise ValueError('Unsupported notice pins version')
    pins = {}
    for group in document['npm']:
        for name, checksum in group['artifacts'].items():
            key = (name, group['version'], checksum)
            if key in pins or not re.fullmatch(r'[0-9a-f]{128}', checksum):
                raise ValueError(f'Invalid or duplicate npm notice pin: {name}')
            pins[key] = group
    return pins


def upstream_notice(cache, fetch, origin, path, digest):
    if not (re.fullmatch(r'[\w.-]+/[\w.-]+', origin['repo'], re.ASCII)
            and re.fullmatch(r'[0-9a-f]{40}', origin['commit'])
            and re.fullmatch(r'[0-9a-f]{64}', digest)
            and all(re.fullmatch(r'[\w.-]+', part, re.ASCII) and part not in ('.', '..')
                    for part in (origin['repo'] + '/' + path).split('/'))):
        raise ValueError(f'Invalid upstream notice pin: {origin["repo"]}/{path}')
    url = f'https://raw.githubusercontent.com/{origin["repo"]}/{origin["commit"]}/{quote(path)}'
    # Cache by both URL and digest so independently pinned upstream sources are
    # fetched separately even when their official file contents are identical.
    local = cache / (sha(url.encode()) + '-' + digest + '.txt')
    cached = local.exists()
    if cached:
        data = local.read_bytes()
    elif fetch:
        with build_opener(NoRedirect).open(url, timeout=60) as response:
            data = response.read(2**20 + 1)
    else:
        raise ValueError(f'Missing cached upstream notice: {url}; prime with --fetch-notices')
    if not 0 < len(data) <= 2**20 or sha(data) != digest:
        raise ValueError(f'Pinned upstream notice SHA-256 mismatch: {url}')
    if not cached:
        local.parent.mkdir(parents=True, exist_ok=True)
        local.write_bytes(data)
    return data, dict(type='upstream-source', url=url, repo=origin['repo'],
                      commit=origin['commit'], basis=origin['basis'])


def npm_legal(row, files, pin, cache, fetch):
    packed = pin.get('packed', {})
    for path, digest in packed.items():
        matches = [data for name, data in files if name == path]
        if len(matches) != 1 or not matches[0] or sha(matches[0]) != digest:
            raise ValueError(f'Pinned in-package notice SHA-256 mismatch: {row["name"]}/{path}')
    result = [(path, data, dict(type='npm-tarball', url=row['download'], sha512=row['checksum']))
              for path, data in files if data]
    origins = ([pin['upstream']] if 'upstream' in pin else []) + pin.get('supplementary_upstream', [])
    for origin in origins:
        for path, digest in origin['files'].items():
            data, provenance = upstream_notice(cache, fetch, origin, path, digest)
            result.append((path, data, provenance))
    return result


def npm_scope(row, pin, inputs, document):
    if row['installed']:
        return 'shipped'
    scope = document['esbuild_scope']
    lock = scope['lock']
    # This classification is for the reviewed Linux/amd64 recipe only. It
    # says nothing about which libraries contributed code to the JS bundle.
    if (row['lock'] == lock and inputs.get(lock) == scope['lock_sha256']
            and inputs.get('Dockerfile') == scope['dockerfile_sha256']):
        if row['location'] in scope['build_only']:
            return 'build-only'
        if row['name'].startswith('@esbuild/') and pin.get('upstream', {}).get('repo') == 'evanw/esbuild':
            return 'absent'
    return 'not-observed'


def legal_path(path, pattern):
    p = PurePosixPath(path)
    # Package paths are labels only; reject traversal and never follow tar links.
    # A legal directory can contain named third-party notices such as typebox-LICENSE.
    return (not p.is_absolute() and len(p.parts) >= 2 and '..' not in p.parts
            and any(pattern.match(part) for part in p.parts[1:]))
