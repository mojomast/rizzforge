#!/usr/bin/env python3
"""Audit committed npm locks and image Debian versions against local advisory snapshots."""
import argparse
from collections import defaultdict
from functools import lru_cache
import json
import os
from pathlib import Path
import subprocess

from inventory import WORK, dump, git_file, npm_locks, sha


@lru_cache(maxsize=None)
def older(installed, fixed):
    code = subprocess.run(['dpkg', '--compare-versions', installed, 'lt', fixed], check=False).returncode
    if code not in (0, 1):
        raise ValueError(f'Invalid dpkg version: {installed!r} or {fixed!r}')
    return code == 0


def debian_report(inventory, tracker):
    suite = inventory['metadata']['suite']
    if inventory['metadata']['distro'] != 'debian':
        raise ValueError('Debian Security Tracker matching requires a Debian image')
    sources = defaultdict(list)
    excluded = []
    for row in inventory['components']:
        if row['kind'] != 'deb':
            continue
        if 'pgdg' in row['sourceVersion']:
            excluded.append(row['location'])
            continue
        sources[row['source'], row['sourceVersion']].append(row['location'])
    findings, undetermined = [], []
    for (name, version), binaries in sorted(sources.items()):
        for advisory, data in sorted(tracker.get(name, {}).items()):
            release = data.get('releases', {}).get(suite)
            if not release:
                continue
            fixed = release.get('fixed_version')
            state = release['status']
            row = dict(id=advisory, source=name, installed=version, binaries=sorted(binaries),
                       fixed=fixed, state=state, urgency=release.get('urgency'),
                       debian_no_dsa=release.get('nodsa_reason') or release.get('nodsa'))
            if state == 'undetermined':
                undetermined.append(row)
            elif state == 'open' or (state == 'resolved' and fixed and fixed != '0' and older(version, fixed)):
                findings.append(row)
    return dict(findings=findings, undetermined=undetermined, excluded_pgdg=sorted(excluded),
                debian_source_versions=len(sources))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('inventory', type=Path)
    cli.add_argument('--osv-scanner', required=True, type=Path)
    cli.add_argument('--osv-cache', required=True, type=Path)
    cli.add_argument('--debian-feed', required=True, type=Path)
    args = cli.parse_args()
    if not args.inventory.resolve().is_relative_to(WORK.resolve()):
        cli.error('inventory must be under .tmp/supply-chain')
    npm_feed = args.osv_cache.resolve() / 'osv-scalibr/npm/all.zip'
    out = args.inventory.resolve().parent.with_name(args.inventory.resolve().parent.name + '-audit')
    feeds = {name: sha(path.read_bytes()) for name, path in
             [('debian', args.debian_feed), ('npm', npm_feed), ('osv-scanner', args.osv_scanner)]}
    inventory_bytes = args.inventory.read_bytes()
    inventory = json.loads(inventory_bytes)
    source = inventory['metadata']['source']
    out.mkdir()
    lock_root = out / 'locks'
    lock_args = []
    for name in npm_locks(source):
        data = git_file(source, name)
        if sha(data) != inventory['metadata']['inputs'][name]:
            raise ValueError(f'Audit lockfile differs from inventory: {name}')
        path = lock_root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        lock_args.append(f'--lockfile={name}')
    env = dict(os.environ, OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY=str(args.osv_cache.resolve()))
    cmd = [str(args.osv_scanner.resolve()), 'scan', 'source', '--offline', '--offline-vulnerabilities',
           '--no-call-analysis', '--no-resolve', '--all-packages', '--all-vulns', '--format=json',
           f'--output-file={out / "npm.json"}', *lock_args]
    result = subprocess.run(cmd, cwd=lock_root, env=env, check=False)
    if result.returncode not in (0, 1):
        raise RuntimeError(f'OSV audit did not complete: exit {result.returncode}')
    expected = {(r['lock'], r['name'], r['version']) for r in inventory['components'] if r['kind'] == 'npm'}
    covered = set()
    for row in json.loads((out / 'npm.json').read_bytes())['results']:
        lock = Path(row['source']['path']).relative_to(lock_root).as_posix()
        covered.update((lock, p['package']['name'], p['package']['version']) for p in row['packages'])
    if expected != covered:
        raise ValueError(f'OSV lockfile coverage mismatch ({len(expected)} expected entries, {len(covered)} observed)')
    report = debian_report(inventory, json.loads(args.debian_feed.read_bytes()))
    dump(out / 'debian.json', report)
    dump(out / 'inputs.json', dict(source=source, image=inventory['metadata']['image']['Id'],
                                  inventory_sha256=sha(inventory_bytes), feed_and_scanner_sha256=feeds,
                                  npm_scanner_exit=result.returncode))
    print(f'Debian: {len(report["findings"])} candidate findings; {len(report["undetermined"])} undetermined')


if __name__ == '__main__':
    main()
