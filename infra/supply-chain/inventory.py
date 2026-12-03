#!/usr/bin/env python3
"""Create deterministic release evidence from Git, a local image and verified caches."""
import argparse
import base64
import datetime
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
from urllib.parse import quote, urlsplit
from urllib.request import build_opener

from notices import NoRedirect, legal_path, npm_legal, npm_pins, npm_scope, sha

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
WORK = ROOT / '.tmp/supply-chain'
LEGAL = re.compile(r'^(licen[cs]es?|copying|copyright|notices?|third[ _-]*party|unlicense|patents)(?:[._ -]|$)', re.I)


def run(*args, **kwargs):
    return subprocess.check_output(args, cwd=ROOT, **kwargs)


def dump(path, obj):
    path.write_text(json.dumps(obj, indent=2, sort_keys=True) + '\n', encoding='utf-8')


def commit_paths(commit):
    return [p.decode() for p in run('git', 'ls-tree', '-r', '--name-only', '-z', commit).split(b'\0') if p]


def git_file(commit, path):
    return run('git', 'show', f'{commit}:{path}')


def npm_locks(commit):
    return sorted(p for p in commit_paths(commit) if Path(p).name == 'package-lock.json')


def purl(kind, name, version, qualifiers=''):
    return f'pkg:{kind}/{quote(name, safe="/")}@{quote(version, safe="")}{qualifiers}'


def component(kind, name, version, location, url='NOASSERTION', **details):
    return dict(id='Component-' + sha(f'{kind}:{location}'.encode()), kind=kind, name=name,
                version=version, location=location, download=url, **details)


def lock_packages(path, data, installed):
    lock = json.loads(data)
    if lock['lockfileVersion'] not in (2, 3):
        raise ValueError(f'{path}: expected npm lockfile version 2 or 3')
    for key, row in sorted(lock['packages'].items()):
        if not key:
            continue
        if row.get('link') or not key.startswith('node_modules/') or '..' in Path(key).parts:
            raise ValueError(f'{path}: unsupported npm lock entry {key}')
        name = row.get('name', key.rsplit('node_modules/', 1)[1])
        full = (Path(path).parent / key).as_posix()
        present = installed.get(full)
        version = row['version']
        if present is not None and present != dict(name=name, version=version):
            raise ValueError(f'Installed npm entry does not match lock: {full}')
        sri = row.get('integrity', '')
        url = row.get('resolved', '')
        parsed = urlsplit(url)
        if not (sri.startswith('sha512-') and parsed.scheme == 'https'
                and parsed.netloc == 'registry.npmjs.org' and not parsed.query and not parsed.fragment):
            raise ValueError(f'{path}: unsupported npm artifact at {key} (need public registry URL and SHA-512)')
        integrity = base64.b64decode(sri[len('sha512-'):], validate=True)
        if len(integrity) != 64:
            raise ValueError(f'{path}: invalid SHA-512 at {key}')
        yield component('npm', name, version, full, url, purl=purl('npm', name, version),
                        lock=path, installed=present is not None, checksum=integrity.hex(),
                        license=row.get('license'), dev=bool(row.get('dev')), optional=bool(row.get('optional')),
                        devOptional=bool(row.get('devOptional')))


def npm_notices(row, fetch, packed=()):
    cache = WORK / 'npm-cache' / (row['checksum'] + '.tgz')
    if cache.exists():
        blob = cache.read_bytes()
    elif fetch:
        with build_opener(NoRedirect).open(row['download'], timeout=60) as response:
            blob = response.read()
    else:
        raise ValueError(f'Missing cached npm tarball: {row["name"]}@{row["version"]}; prime with --fetch-npm')
    if hashlib.sha512(blob).hexdigest() != row['checksum']:
        raise ValueError(f'Locked SHA-512 mismatch: {row["name"]}@{row["version"]}')
    if not cache.exists():
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_bytes(blob)
    with tarfile.open(fileobj=io.BytesIO(blob), mode='r:gz') as tar:
        # Read regular files only; never install or extract archive paths.
        return [(m.name, tar.extractfile(m).read()) for m in tar if m.isfile()
                and (legal_path(m.name, LEGAL) or top_manifest(m.name) or m.name in packed)]


def top_manifest(path):
    p = Path(path)
    return not p.is_absolute() and len(p.parts) == 2 and p.parts[0] != '..' and p.name == 'package.json'


def docker_read(image, entry, *args, data=None):
    return run('docker', 'run', '--rm', '--pull=never', '--network=none', '--read-only', '--no-healthcheck',
               '--cap-drop=ALL', '--security-opt=no-new-privileges', '-i', '--entrypoint', entry,
               image, *args, input=data)


def go_inventory(source, gap):
    env = dict(os.environ, GOWORK='off', GOFLAGS='', GOPROXY='off', GOTOOLCHAIN='local',
               GOOS='linux', GOARCH='amd64')
    toolchain = run('go', 'env', 'GOVERSION', env=env).decode().strip()
    run('go', 'mod', 'verify', env=env)
    sums = {(name, version): checksum for name, version, checksum in
            (line.split() for line in git_file(source, 'go.sum').decode().splitlines())}
    graph = run('go', 'list', '-mod=readonly', '-m', '-f',
                '{{if .Replace}}replace: {{.Path}}{{else}}{{.Path}} {{.Version}}{{end}}',
                'all', env=env).decode().splitlines()
    selected = set(run('go', 'list', '-mod=readonly', '-deps', '-f',
                       '{{if .Module}}{{.Module.Path}} {{.Module.Version}}{{end}}',
                       './cmd/rizzforge-net', env=env).decode().splitlines())
    rows = []
    for line in sorted(graph):
        name, version = line.split(' ', 1)
        if name == 'replace:':
            raise ValueError(f'Unsupported Go module replacement: {version}')
        if not version or (name, version) not in sums:
            continue
        data = json.loads(run('go', 'mod', 'download', '-json', f'{name}@{version}', env=env))
        if data['Sum'] != sums[name, version] or data['GoModSum'] != sums[name, version+'/go.mod']:
            raise ValueError(f'Committed Go checksum mismatch: {name}@{version}')
        row = component('go', name, version, f'{name}@{version}', purl=purl('golang', name, version),
                        lock='go.sum', module_sum=data['Sum'], go_mod_sum=data['GoModSum'], installed=False)
        path = Path(data['Dir'])
        legal = [(p.name, p.read_bytes()) for p in sorted(path.iterdir()) if p.is_file() and LEGAL.match(p.name)]
        row['scope'] = 'go-companion-dependency' if line in selected else 'go-module-graph'
        if (name, version, row['module_sum']) == (gap['name'], gap['version'], gap['module_sum']):
            if line not in selected:
                row['scope'] = 'absent'
            if not legal:
                row['notice_review'] = gap['gap']
        provenance = dict(type='go-module', module=name, version=version, sum=row['module_sum'])
        rows.append((row, [(p, b, provenance) for p, b in legal]))
    return toolchain, len(graph) - 1 - len(rows), rows


def sboms(out, rows, meta, timestamp):
    # Namespace binds evidence inputs and contents without introducing a random UUID.
    digest = sha(json.dumps([meta, rows], sort_keys=True).encode())
    cdx = dict(bomFormat='CycloneDX', specVersion='1.6', version=1,
               metadata={'timestamp': timestamp, 'properties': [
                   {'name': 'rizzforge:git', 'value': meta['source']},
                   {'name': 'rizzforge:image', 'value': meta['image']['Id']}]}, components=[])
    spdx = dict(spdxVersion='SPDX-2.3', dataLicense='CC0-1.0', SPDXID='SPDXRef-DOCUMENT',
                name='rizzforge-supply-chain', documentNamespace=f'https://rizzforge.invalid/spdx/{digest}',
                creationInfo={'created': timestamp, 'creators': ['Tool: rizzforge-supply-chain']},
                comment=f'Git {meta["source"]}; image {meta["image"]["Id"]}',
                packages=[], relationships=[])
    for row in rows:
        ref, name, version = (row[k] for k in ('id', 'name', 'version'))
        properties = {k: str(row[k]) for k in ('kind', 'location', 'installed', 'scope', 'lock', 'module_sum',
                                              'go_mod_sum', 'source', 'sourceVersion', 'arch', 'sha256') if k in row}
        c = {'type': 'library' if row['kind'] != 'node' else 'application', 'bom-ref': ref,
             'name': name, 'version': version, 'purl': row['purl'],
             'properties': [{'name': f'rizzforge:{k}', 'value': v} for k, v in properties.items()]}
        s = dict(name=name, versionInfo=version, SPDXID='SPDXRef-'+ref, filesAnalyzed=False,
                 downloadLocation=row['download'], licenseConcluded='NOASSERTION',
                 licenseDeclared='NOASSERTION', copyrightText='NOASSERTION',
                 comment=json.dumps(properties, sort_keys=True), externalRefs=[dict(
                     referenceCategory='PACKAGE-MANAGER', referenceType='purl', referenceLocator=row['purl'])])
        if row.get('license'):
            c['licenses'] = [{'license': {'name': row['license']}}]
            s['licenseComments'] = 'npm declaration: ' + row['license']
        if 'checksum' in row:
            c['hashes'] = [{'alg': 'SHA-512', 'content': row['checksum']}]
            s['checksums'] = [{'algorithm': 'SHA512', 'checksumValue': row['checksum']}]
        cdx['components'].append(c)
        spdx['packages'].append(s)
        spdx['relationships'].append(dict(spdxElementId='SPDXRef-DOCUMENT', relationshipType='DESCRIBES',
                                          relatedSpdxElement=s['SPDXID']))
    dump(out / 'inventory.cdx.json', cdx)
    dump(out / 'inventory.spdx.json', spdx)


def reconcile_npm(locks, snapshot):
    shipped = snapshot['locks']
    if 'package-lock.json' not in shipped or any(path not in locks or sha(locks[path]) != digest
                                                for path, digest in shipped.items()):
        raise ValueError('Image npm lockfiles differ from tracked source')
    npm = [row for path, data in sorted(locks.items()) for row in
           lock_packages(path, data, snapshot['npm'] if path in shipped else {})]
    observed = [row['location'] for row in npm if row['installed']]
    if len(observed) != len(set(observed)) or set(observed) != set(snapshot['npm']):
        raise ValueError('Image npm installs must match exactly one shipped lock entry each')
    for row in npm:
        if row['lock'] in shipped and not any(row[k] for k in ('installed', 'dev', 'optional', 'devOptional')):
            raise ValueError(f'Required npm dependency missing from image: {row["location"]}')
    return npm


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--source', default='HEAD')
    cli.add_argument('--image', required=True)
    cli.add_argument('--out', default='evidence', help='fresh directory name under .tmp/supply-chain')
    cli.add_argument('--fetch-npm', action='store_true', help='GET missing public tarballs by locked URL')
    cli.add_argument('--fetch-notices', action='store_true', help='GET missing Git-pinned upstream legal files')
    args = cli.parse_args()
    if (not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]*', args.out)
            or args.out in ('npm-cache', 'notice-cache', 'feeds')):
        cli.error('expected a fresh local output directory name')
    out = WORK / args.out
    if out.exists():
        cli.error(f'output already exists: {out}')
    source = run('git', 'rev-parse', '--verify', args.source+'^{commit}').decode().strip()
    image = json.loads(run('docker', 'image', 'inspect', '--', args.image))[0]
    iid = image['Id']
    if (image['Os'], image['Architecture']) != ('linux', 'amd64'):
        cli.error('expected linux/amd64 production image')
    snapshot = json.loads(docker_read(iid, 'node', '-', data=(HERE / 'image.cjs').read_bytes()))
    locks = {path: git_file(source, path) for path in npm_locks(source)}
    npm = reconcile_npm(locks, snapshot)
    pin_path = 'infra/supply-chain/notice-pins.json'
    pins_document = json.loads(git_file(source, pin_path))
    pins = npm_pins(pins_document)
    inputs = {p: sha(git_file(source, p)) for p in sorted(locks.keys() | {'go.mod', 'go.sum', 'Dockerfile', pin_path})}
    for path in ('go.mod', 'go.sum'):
        if (ROOT / path).read_bytes() != git_file(source, path):
            raise ValueError(f'{path} differs from {source}')
    if (subprocess.run(['git', 'diff', '--quiet', source, '--', '*.go'], cwd=ROOT).returncode
            or run('git', 'ls-files', '--others', '--exclude-standard', '-z', '--', '*.go')):
        raise ValueError(f'Go source differs from {source}')
    stamp = run('git', 'show', '-s', '--format=%ct', source)
    timestamp = datetime.datetime.fromtimestamp(int(stamp), datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    go_version, go_graph_only, go_rows = go_inventory(source, pins_document['go_gap'])
    node_base, = re.findall(r'^FROM (\S+@sha256:[a-f0-9]{64}) AS node$',
                            git_file(source, 'Dockerfile').decode(), flags=re.M | re.I)
    builder = docker_read(node_base, 'node', '-e', '''
        const fs=require('fs'), crypto=require('crypto');
        console.log(JSON.stringify({sha256:crypto.createHash('sha256').update(fs.readFileSync(process.execPath)).digest('hex'),
          license:fs.readFileSync('/usr/local/LICENSE').toString('base64')}));''')
    builder = json.loads(builder)
    node = snapshot['node']
    if builder['sha256'] != node['sha256']:
        raise ValueError('Image Node binary does not match pinned Node stage')

    def collect_npm(row):
        pin = pins.get((row['name'], row['version'], row['checksum']), {})
        files = npm_notices(row, args.fetch_npm, pin.get('packed', {}))
        manifests = [json.loads(data) for path, data in files if top_manifest(path)]
        if len(manifests) != 1 or (manifests[0]['name'], manifests[0]['version']) != (row['name'], row['version']):
            raise ValueError(f'Locked npm tarball identity mismatch: {row["location"]}')
        row['license'] = row['license'] or manifests[0].get('license')
        if not isinstance(row['license'], str):
            row['license'] = None
        row['scope'] = npm_scope(row, pin, inputs, pins_document)
        if 'gap' in pin:
            row['notice_review'] = pin['gap']
        files = [(p, b) for p, b in files if not top_manifest(p)]
        return row, npm_legal(row, files, pin, WORK / 'notice-cache', args.fetch_notices)

    # Serialize cache writes: several components share one upstream file.
    npm_rows = [collect_npm(row) for row in npm]
    deb_rows = []
    for deb in sorted(snapshot['dpkg'], key=lambda row: (row['name'], row['arch'])):
        name, version, arch = (deb.pop(k) for k in ('name', 'version', 'arch'))
        legal = deb.pop('notice')
        copyright_text = base64.b64decode(legal) if legal is not None else None
        references = set(re.findall(rb'/usr/share/common-licenses/([a-zA-Z0-9.-]+)', copyright_text or b''))
        common = [(f'/usr/share/common-licenses/{p}', base64.b64decode(snapshot['common'][p]))
                  for p in sorted(ref.decode() for ref in references) if p in snapshot['common']]
        deb_rows.append((component('deb', name, version, f'{name}:{arch}', installed=True, scope='shipped', arch=arch,
                                   purl=purl('deb', f'{snapshot["distro"]}/{name}', version,
                                             f'?arch={arch}&distro={snapshot["suite"]}'), **deb),
                         [(p, b, dict(type='image-filesystem', image=iid))
                          for p, b in [('copyright', copyright_text)] + common if b]))
    node_rows = [(component('node', 'node', node['version'], '/usr/local/bin/node', installed=True, scope='shipped',
                            sha256=node['sha256'], purl=purl('generic', 'node', node['version'])),
                  [('/usr/local/LICENSE', base64.b64decode(builder['license']),
                    dict(type='image-filesystem', image=node_base))])]
    out.mkdir(parents=True)
    rows, notice_index = [], []
    for row, legal in npm_rows + go_rows + deb_rows + node_rows:
        rows.append(row)
        entries = []
        for idx, (name, data, provenance) in enumerate(sorted(legal, key=lambda item: (item[0], item[2]['type']))):
            path = Path('notices') / row['id'] / f'{idx:03d}.txt'
            (out / path).parent.mkdir(parents=True, exist_ok=True)
            (out / path).write_bytes(data)
            entries.append(dict(original=name, path=path.as_posix(), sha256=sha(data), provenance=provenance))
        notice_index.append(dict(id=row['id'], name=row['name'], version=row['version'], kind=row['kind'],
                                 location=row['location'], scope=row['scope'], license=row.get('license'), files=entries,
                                 status=('review-required' if 'notice_review' in row and entries else
                                         'collected' if entries else 'missing'),
                                 **({'review': row['notice_review']} if 'notice_review' in row else {})))
    meta = dict(source=source, image={k: image[k] for k in ('Id', 'Os', 'Architecture')},
                distro=snapshot['distro'], suite=snapshot['suite'], node_base=node_base, go_version=go_version,
                go_graph_without_zip_sum=go_graph_only,
                inputs=inputs,
                image_locks=snapshot['locks'])
    dump(out / 'inventory.json', dict(metadata=meta, components=rows))
    dump(out / 'notices.json', notice_index)
    sboms(out, rows, meta, timestamp)
    manifest = ''.join(f'{sha(p.read_bytes())}  {p.relative_to(out).as_posix()}\n'
                       for p in sorted(out.rglob('*')) if p.is_file())
    (out / 'SHA256SUMS').write_text(manifest, encoding='ascii')
    print(f'{len(rows)} component records, {sum(bool(n["files"]) for n in notice_index)} with notice files: {out}')


if __name__ == '__main__':
    main()
