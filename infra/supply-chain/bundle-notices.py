#!/usr/bin/env python3
"""Reproduce and collect third-party notices for the production draft browser JS."""
import argparse
from collections import defaultdict
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile

from inventory import LEGAL, docker_read, dump, git_file, lock_packages, run
from notices import legal_path, sha


DRAFT = Path('apps/draft-client')
LOCK = (DRAFT / 'package-lock.json').as_posix()
LOCK_SHA256 = '63f482629afbf19f25deefc169df355d501d322e08ebd5dc8dc0067800ea101a'
CONTRIBUTOR_PATHS_SHA256 = 'efe0485a9559e0b78d6474853167c0b55252a878f98f0729a14c7f74434129ea'
LICENSES = {
    'lib0': ('package/LICENSE', '5446db1e43fe52faf3faab7e9959fe3762ac11bdc61c0945934c498affd52d73'),
    'yjs': ('package/LICENSE', '341baa53605ed85d6f95782322854cca56c655ebc7fd4712649b8e7afc6020ff'),
    'esbuild': ('package/LICENSE.md', 'b40ec5baec7bb34fa5b1c09521fa3cd52d5fad7adafed74932a2010d3612a681'),
}
ASSET = '/app/apps/web/draft.js'


def instrument(script):
    # Add observations only; take all build options from the tracked recipe.
    option = b'bundle: true, minify:'
    end = b'console.log(`Draft bundle:'
    if script.count(option) != 1 or script.count(end) != 1:
        raise ValueError('Draft build recipe changed; review instrumentation')
    return script.replace(option, b'bundle: true, metafile: true, minify:').replace(
        end, b"await writeFile(new URL('./dist/draft-meta.json', import.meta.url), "
             b'JSON.stringify(out.metafile));\n' + end)


def contributors(meta, bundle):
    output, = meta['outputs'].values()
    if (output.get('entryPoint') != 'apps/web/draft-src.js' or output['bytes'] != len(bundle)
            or output['imports']):
        raise ValueError('Unexpected draft output or external imports')
    positive = {}
    for path, info in sorted(output['inputs'].items()):
        size = info['bytesInOutput']
        pp = PurePosixPath(path)
        if pp.is_absolute() or '..' in pp.parts or path not in meta['inputs'] or type(size) is not int or size < 0:
            raise ValueError(f'Invalid draft input: {path}')
        if size:
            positive[path] = size
    return positive


def read_artifact(row, tgz, paths, stage):
    blob = tgz.read_bytes()
    if hashlib.sha512(blob).hexdigest() != row['checksum']:
        raise ValueError(f'Locked tarball SHA-512 mismatch: {row["name"]}')
    prefix = row['location'] + '/'
    expected = {'package/' + path.removeprefix(prefix): path for path in paths}
    matched, legal = set(), {}
    with tarfile.open(fileobj=io.BytesIO(blob), mode='r:gz') as tar:
        for item in tar:
            if not item.isfile():
                continue
            if item.name in expected:
                if item.name in matched or tar.extractfile(item).read() != (stage / expected[item.name]).read_bytes():
                    raise ValueError(f'Installed contributor differs from locked tarball: {item.name}')
                matched.add(item.name)
            if legal_path(item.name, LEGAL):
                if item.name in legal:
                    raise ValueError(f'Duplicate package legal file: {item.name}')
                legal[item.name] = tar.extractfile(item).read()
    if matched != set(expected):
        raise ValueError(f'Missing contributing source from locked tarball: {row["name"]}')
    filename, digest = LICENSES[row['name']]
    if set(legal) != {filename} or sha(legal[filename]) != digest:
        raise ValueError(f'Draft package legal files changed: {row["name"]}')
    return filename, legal[filename]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', default='HEAD')
    parser.add_argument('--image', required=True, help='local linux/amd64 production image')
    parser.add_argument('--stage', type=Path, required=True, help='throwaway Git archive with draft-client npm ci complete')
    parser.add_argument('--npm-tarballs', type=Path, required=True, help='read-only inventory npm-cache directory')
    parser.add_argument('--out', type=Path, required=True, help='fresh output directory outside the stage')
    args = parser.parse_args()
    stage, out = args.stage.resolve(), args.out.resolve()
    if out.is_relative_to(stage) or out.exists():
        parser.error('--out must be fresh and outside --stage')
    source = run('git', 'rev-parse', '--verify', args.source + '^{commit}').decode().strip()
    image, = json.loads(run('docker', 'image', 'inspect', '--', args.image))
    if (image['Os'], image['Architecture']) != ('linux', 'amd64'):
        parser.error('expected linux/amd64 production image')
    recipe_path = (DRAFT / 'build.mjs').as_posix()
    inputs = {path: git_file(source, path) for path in (
        'Dockerfile', recipe_path, LOCK, 'apps/draft-client/package.json',
        'apps/planner/package.json', 'apps/draft-client/model.mjs', 'apps/web/draft-src.js',
        'infra/supply-chain/notice-browser-draft.txt')}
    for path, data in inputs.items():
        if (stage / path).read_bytes() != data:
            raise ValueError(f'Staged {path} differs from {source}')
    if sha(inputs[LOCK]) != LOCK_SHA256:
        raise ValueError('Draft lock changed; re-review composition and legal files')
    node, = re.findall(rb'^FROM (\S+@sha256:[a-f0-9]{64}) AS node$', inputs['Dockerfile'], re.M)
    # Run the observed recipe in the same /app path as Dockerfile, offline.
    diag = DRAFT / 'build-notice-evidence.mjs'
    with (stage / diag).open('xb') as f:
        f.write(instrument(inputs[recipe_path]))
    try:
        subprocess.run(['docker', 'run', '--rm', '--pull=never', '--network=none', '--platform=linux/amd64',
                        '--mount', f'type=bind,src={stage},dst=/app', '-w', '/app',
                        '--cap-drop=ALL', '--security-opt=no-new-privileges',
                        node.decode(), 'node', diag.as_posix()], check=True)
    finally:
        (stage / diag).unlink()
    dist = stage / DRAFT / 'dist'
    bundle = (dist / 'draft.js').read_bytes()
    if bundle != docker_read(image['Id'], 'cat', ASSET):
        raise ValueError('Instrumented browser bundle differs from the production asset')
    meta = json.loads((dist / 'draft-meta.json').read_bytes())
    positive = contributors(meta, bundle)
    packages = defaultdict(dict)
    by_location = {r['location']: r for r in lock_packages(LOCK, inputs[LOCK], {})}
    third_party = [path for path in positive if 'node_modules' in PurePosixPath(path).parts]
    if set(positive) - set(third_party) != {'apps/draft-client/model.mjs', 'apps/web/draft-src.js'}:
        raise ValueError('Local draft inputs changed; re-review notices')
    if sha(''.join(path + '\n' for path in sorted(third_party)).encode()) != CONTRIBUTOR_PATHS_SHA256:
        raise ValueError('Third-party draft inputs changed; re-review notices')
    for path in third_party:
        location = max((key for key in by_location if path.startswith(key + '/')), key=len)
        packages[location][path] = positive[path]
    if {by_location[k]['name'] for k in packages} != {'lib0', 'yjs'}:
        raise ValueError('Unexpected draft contributors')
    sections, report = [], []

    def collect(location, paths):
        row = by_location[location]
        filename, text = read_artifact(row, args.npm_tarballs / (row['checksum'] + '.tgz'), paths, stage)
        identifier = f'{row["name"]}@{row["version"]}'
        sections.append(f'{identifier} ({filename})\n\n'.encode() + text)
        return dict(package=identifier, url=row['download'], sha512=row['checksum'],
                    notice_path=filename, notice_sha256=sha(text))

    for location, paths in sorted(packages.items()):
        report.append(dict(collect(location, paths), inputs=paths, attributed_bytes=sum(paths.values())))
    # esbuild's generated export helper appears in the bytes but has no npm
    # input in its metafile. Preserve compiler runtime attribution separately.
    helper = dict(collect(f'{DRAFT}/node_modules/esbuild', {}),
                  basis='compiler-generated __export / __defProp helper (manual source comparison)',
                  runtime_source='https://raw.githubusercontent.com/evanw/esbuild/'
                  '609683d892977362a0f99026cb74b96263d728a9/internal/runtime/runtime.go',
                  runtime_source_sha256='f198574bac5592f0b39a2165bd38651b185e5a5cbc75d864092e555d459b94d8')
    out.mkdir(parents=True, exist_ok=False)
    notices = b'Third-party notices for apps/web/draft.js\n\n' + b'\n\n'.join(sections)
    if notices != inputs['infra/supply-chain/notice-browser-draft.txt'] or notices not in bundle:
        raise ValueError('Production browser asset lacks the verified notice text')
    (out / 'draft.js.NOTICES.txt').write_bytes(notices)
    dump(out / 'bundle.json', dict(source=source, image=image['Id'], node=node.decode(), asset=ASSET,
                                   bytes=len(bundle), sha256=sha(bundle), notices_sha256=sha(notices),
                                   inputs={k: sha(v) for k, v in inputs.items()}, packages=report, compiler_helper=helper,
                                   unattributed_input_files=sorted(set(meta['inputs']) - set(positive)),
                                   positive_inputs=positive))
    dump(out / 'esbuild-metafile.json', meta)


if __name__ == '__main__':
    main()
