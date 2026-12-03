#!/usr/bin/env python3
"""Create and verify one fresh, loopback-only rizzforge installation."""
import argparse
import http.client
import json
import os
import re
import shlex
import socket
import subprocess
import sys
import tempfile
import time
import uuid


SOCKET = 'unix:///var/run/docker.sock'
PREFIX = 'io.rizzforge.tenant'
ENTRYPOINT = ['bash', '/opt/rizzforge/entrypoint.sh']
COMMAND = ['node', 'apps/api/server.mjs']
DOCKER = []
ENV = {k: v for k, v in os.environ.items() if not k.startswith('DOCKER_')}
HEX64 = r'[a-f0-9]{64}'
# The image's fetch-based check does not reliably send the canonical Host for
# a custom published port. Use node:http explicitly for in-container probes.
HTTP_PROBE = '''
const req = require('node:http').get({ hostname: '127.0.0.1', port: 7410, path: process.argv[1],
  headers: { host: new URL(process.env.RIZZFORGE_ORIGIN).host }, signal: AbortSignal.timeout(2000),
}, res => {
  if (res.statusCode !== 200) process.exitCode = 1;
  if (process.argv[1] === '/readyz') res.resume(); else res.pipe(process.stdout);
});
req.on('error', () => { process.exitCode = 1; });
'''
HEALTH = shlex.join(['node', '-e', HTTP_PROBE, '/readyz'])


class Refused(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refused(message)


def docker(*args):
    # Never forward daemon stderr or arbitrary product output to the operator.
    run = subprocess.run([*DOCKER, *args], env=ENV, capture_output=True, text=True, timeout=100)
    require(run.returncode == 0, f'Docker {" ".join(args[:2])} failed')
    return run.stdout.strip()


def inspect(kind, target):
    return json.loads(docker(kind, 'inspect', '--', target))[0]


def profile(tenant, port, allocation):
    require(isinstance(tenant, str) and re.fullmatch(r'[a-z][a-z0-9]*(?:-[a-z0-9]+)*', tenant)
            and len(tenant) <= 40, 'invalid tenant slug (lowercase, at most 40 characters)')
    require(type(port) is int and 1024 <= port <= 65535, 'port must be 1024–65535')
    require(isinstance(allocation, str) and re.fullmatch(r'[a-f0-9]{32}', allocation), 'invalid allocation ID')
    name = f'rizzforge-tenant-{tenant}'
    return name, f'{name}-data', f'{name}-net', {
        PREFIX: tenant, f'{PREFIX}.port': str(port), f'{PREFIX}.allocation': allocation,
    }


def labels_match(obj, labels):
    return all((obj or {}).get(key) == value for key, value in labels.items())


def check_volume(volume, labels):
    v = inspect('volume', volume)
    require(v['Name'] == volume and v['Driver'] == 'local' and v['Scope'] == 'local'
            and not v['Options'] and labels_match(v['Labels'], labels),
            'volume does not match this allocation (or is not an ordinary local volume)')
    return v['Mountpoint']


def check_network(network, network_id, labels):
    n = inspect('network', network_id)
    require(n['Name'] == network and n['Id'] == network_id and n['Driver'] == 'bridge'
            and n['Scope'] == 'local' and labels_match(n['Labels'], labels),
            'network does not match this allocation')
    return n


def check_container(r, running):
    name, volume, network, labels = profile(r['tenant'], r['port'], r['allocation'])
    mountpoint = check_volume(volume, labels)
    n = check_network(network, r['networkId'], labels)
    c = inspect('container', r['containerId'])
    config, host = c['Config'], c['HostConfig']
    binds = {'7410/tcp': [{'HostIp': '127.0.0.1', 'HostPort': str(r['port'])}]}
    origin = f"http://127.0.0.1:{r['port']}"
    require(c['Id'] == r['containerId'] and c['Name'] == f'/{name}' and c['Image'] == r['imageId']
            and labels_match(config['Labels'], labels) and config['Entrypoint'] == ENTRYPOINT
            and config['Cmd'] == COMMAND and config['User'] == '999:999' and config['StopTimeout'] == 60
            and config['Healthcheck']['Test'] == ['CMD-SHELL', HEALTH]
            and [e for e in config['Env'] if e.startswith('RIZZFORGE_ORIGIN=')] == [f'RIZZFORGE_ORIGIN={origin}']
            and host['PortBindings'] == binds and not host['PublishAllPorts']
            and host['NetworkMode'] in (n['Name'], n['Id']) and not host['Privileged']
            and host['CapDrop'] == ['ALL'] and host['SecurityOpt'] == ['no-new-privileges'],
            'container identity or runtime configuration mismatch')
    mounts = {m['Destination']: m for m in c['Mounts']}
    data = mounts.get('/data', {})
    require(set(mounts) <= {'/data', '/var/lib/postgresql/data'} and len(mounts) == len(c['Mounts'])
            and data.get('Type') == 'volume' and data.get('Name') == volume and data.get('Driver') == 'local'
            and data.get('RW') is True and data.get('Source') == mountpoint,
            'container /data is not the confirmed allocation volume')
    legacy = mounts.get('/var/lib/postgresql/data')
    require(legacy is None or (legacy['Type'] == 'volume' and legacy['Driver'] == 'local'
                               and re.fullmatch(HEX64, legacy['Name'])), 'unexpected legacy image volume')
    if running:
        attached = c['NetworkSettings']['Networks']
        require(c['State']['Running'] and c['State']['Health']['Status'] == 'healthy'
                and {port: published for port, published in c['NetworkSettings']['Ports'].items() if published} == binds
                and set(attached) == {network} and attached[network]['NetworkID'] == n['Id']
                and set(n['Containers']) == {c['Id']}, 'running endpoints or health do not match receipt')
    return c


def identity(r):
    def extract(text):
        proto = json.loads(text)
        value = proto.get('instanceFingerprint')
        require('1' in proto.get('versions', []) and isinstance(value, str) and re.fullmatch(HEX64, value),
                'invalid enrollment protocol identity')
        return value

    port = r['port']
    cid = r['containerId']
    inside = extract(docker('exec', cid, 'node', '-e', HTTP_PROBE, '/enroll/v1/protocol'))
    client = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        client.request('GET', '/enroll/v1/protocol')
        reply = client.getresponse()
        require(reply.status == 200 and extract(reply.read(4096)) == inside,
                'published loopback endpoint does not match container identity')
    finally:
        client.close()
    control = docker('exec', '-e', 'LC_ALL=C', cid, 'pg_controldata', '/data/postgres')
    pg = re.search(r'^Database system identifier:\s+([1-9][0-9]{0,19})$', control, re.MULTILINE)
    require(pg, 'cannot confirm PostgreSQL cluster identity')
    return {'fingerprint': inside, 'pgSystemId': pg[1]}


def provision(tenant, port, image):
    allocation = uuid.uuid4().hex
    name, volume, network, labels = profile(tenant, port, allocation)
    for kind, resource in [('container', name), ('volume', volume), ('network', network)]:
        listing = ('-a', '--format', '{{.Names}}') if kind == 'container' else ('--format', '{{.Name}}')
        require(resource not in docker(kind, 'ls', *listing).splitlines(), f'{kind} name already exists: {resource}')
    require(not docker('container', 'ls', '-aq', '--filter', f'label={PREFIX}.port={port}'),
            'port already reserved by a tenant container (including stopped containers)')
    with socket.socket() as probe:
        try:
            probe.bind(('127.0.0.1', port))
        except OSError as error:
            raise Refused('loopback port is unavailable') from error
    img = inspect('image', image)
    cfg = img['Config']
    image_id = img['Id']
    require(re.fullmatch(f'sha256:{HEX64}', image_id) and cfg['Entrypoint'] == ENTRYPOINT
            and cfg['Cmd'] == COMMAND and cfg['User'] == '999:999'
            and set(cfg['Volumes']) <= {'/data', '/var/lib/postgresql/data'} and '/data' in cfg['Volumes'],
            'a trusted local production image is required')

    print(f'Allocating {name}, {volume}, {network}; allocation {allocation}. No automatic cleanup on failure.',
          file=sys.stderr, flush=True)
    tags = [arg for key, val in labels.items() for arg in ('--label', f'{key}={val}')]
    # Docker volume create can return an existing same-name volume in a race.
    # The fresh allocation label must be present BEFORE create may mount it.
    require(docker('volume', 'create', '--driver', 'local', *tags, volume) == volume,
            'unexpected volume name from Docker')
    check_volume(volume, labels)
    network_id = docker('network', 'create', '--driver', 'bridge', *tags, network)
    require(re.fullmatch(HEX64, network_id), 'invalid network ID')
    check_network(network, network_id, labels)
    cid = docker('container', 'create', '--pull=never', '--name', name, *tags, '--network', network_id,
                 '--publish', f'127.0.0.1:{port}:7410/tcp', '--env', f'RIZZFORGE_ORIGIN=http://127.0.0.1:{port}',
                 '--health-cmd', HEALTH,
                 '--stop-timeout', '60', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                 '--mount', f'type=volume,src={volume},dst=/data', image_id)
    require(re.fullmatch(HEX64, cid), 'invalid container ID')
    r = dict(version=1, tenant=tenant, port=port, allocation=allocation, networkId=network_id,
             containerId=cid, imageId=image_id)
    check_container(r, running=False)
    docker('container', 'start', cid)
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        state = inspect('container', cid)['State']
        require(state['Running'], 'tenant container stopped before becoming healthy')
        if state.get('Health', {}).get('Status') == 'healthy':
            break
        time.sleep(1)
    else:
        raise Refused('tenant container did not become healthy')
    check_container(r, running=True)
    r.update(identity(r))
    return r


def verify(path):
    with open(path, encoding='utf-8') as file:
        r = json.loads(file.read(8192))
    patterns = dict(networkId=HEX64, containerId=HEX64, imageId=f'sha256:{HEX64}',
                    fingerprint=HEX64, pgSystemId=r'[1-9][0-9]{0,19}')
    require(type(r) is dict and r.get('version') == 1
            and set(r) == {'version', 'tenant', 'port', 'allocation', *patterns}
            and all(isinstance(r[key], str) and re.fullmatch(pattern, r[key]) for key, pattern in patterns.items()),
            'malformed deployment receipt')
    check_container(r, running=True)
    require(identity(r) == {key: r[key] for key in ('fingerprint', 'pgSystemId')},
            'installation or PostgreSQL identity no longer matches receipt')
    return r


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    new = sub.add_parser('provision', help='create a fresh deployment; never adopt or delete resources')
    new.add_argument('tenant')
    new.add_argument('port', type=int)
    new.add_argument('image', help='trusted locally available rizzforge production image')
    check = sub.add_parser('verify', help='confirm an existing running deployment against its original receipt')
    check.add_argument('receipt')
    args = parser.parse_args()
    os.umask(0o077)
    try:
        # Pin the local socket and ignore CLI contexts, credentials and proxy injection.
        with tempfile.TemporaryDirectory(prefix='rizzforge-tenant-docker.') as config:
            DOCKER[:] = ['docker', '--config', config, '--host', SOCKET]
            require(docker('version', '--format', '{{.Server.Os}}') == 'linux', 'Linux Docker Engine is required')
            receipt = provision(args.tenant, args.port, args.image) if args.action == 'provision' else verify(args.receipt)
            print(json.dumps(receipt, indent=2, sort_keys=True))
    except Refused as error:
        print(f'rizzforge tenant: {error}', file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError,
            http.client.HTTPException, subprocess.SubprocessError):
        print('rizzforge tenant: cannot read or confirm deployment metadata', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
