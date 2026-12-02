#!/usr/bin/env python3
"""Offline detached Ed25519 signatures for exact local image archive bytes."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile


def sha256(stream):
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b''):
        digest.update(block)
    return digest.hexdigest()


def read_member(tar, name, limit):
    member = tar.getmember(name)
    if not member.isfile() or member.size > limit:
        raise ValueError(f'Invalid archive member: {name}')
    with tar.extractfile(member) as stream:
        return stream.read()


def statement(args):
    with args.archive.open('rb') as stream:
        # No tar paths are extracted. This is a Docker archive/config ID, not
        # an OCI registry manifest digest or a provenance attestation.
        digest = sha256(stream)
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode='r:') as tar:
            manifest = json.loads(read_member(tar, 'manifest.json', 1024 * 1024))
            if not isinstance(manifest, list) or len(manifest) != 1:
                raise ValueError('Expected one Docker image in the archive')
            config = read_member(tar, manifest[0]['Config'], 16 * 1024 * 1024)
        if 'sha256:' + hashlib.sha256(config).hexdigest() != args.image_id:
            raise ValueError('Archive Docker config digest does not match expected image ID')
    with args.evidence_manifest.open('rb') as stream:
        evidence = sha256(stream)
    return (json.dumps({
        'schema': 'rizzforge.local-image-signature.v1',
        'purpose': args.purpose,
        'source': args.source,
        'docker_config_id': args.image_id,
        'archive_sha256': digest,
        'evidence_manifest_sha256': evidence,
    }, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')


def openssl(*args):
    return subprocess.run(['openssl', *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, check=True,
                          # No user config, agents, providers or network credentials.
                          env={'PATH': os.defpath, 'OPENSSL_CONF': os.devnull}).stdout


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest='command', required=True)
    sign = commands.add_parser('sign')
    sign.add_argument('--private-key', type=Path, required=True)
    verify = commands.add_parser('verify')
    verify.add_argument('--trusted-public-key', type=Path, required=True)
    for command in (sign, verify):
        command.add_argument('--purpose', choices=['fixture', 'release'], required=True)
        command.add_argument('--source', required=True, help='expected full Git commit ID')
        command.add_argument('--image-id', required=True, help='expected Docker config ID, not image tag')
        command.add_argument('--archive', type=Path, required=True, help='uncompressed single-image docker save output')
        command.add_argument('--evidence-manifest', type=Path, required=True, help='reviewed evidence SHA256SUMS')
        command.add_argument('--signature', type=Path, required=True)
    args = cli.parse_args()
    if not re.fullmatch(r'[0-9a-f]{40}', args.source) or not re.fullmatch(r'sha256:[0-9a-f]{64}', args.image_id):
        cli.error('expected full lowercase Git SHA and sha256 Docker config ID')
    verifying = args.command == 'verify'
    try:
        data = statement(args)
        key = str((args.trusted_public_key if verifying else args.private_key).resolve(strict=True))
        public = ['-pubin'] if verifying else ['-passin', 'pass:']
        # Exact SubjectPublicKeyInfo DER prefix for a 32-byte Ed25519 public key.
        pub_der = openssl('pkey', *public, '-in', key, '-pubout', '-outform', 'DER')
        if len(pub_der) != 44 or not pub_der.startswith(bytes.fromhex('302a300506032b6570032100')):
            raise ValueError('Expected an Ed25519 key')
        # Older OpenSSL 3.x needs a seekable input for one-shot Ed25519.
        with tempfile.NamedTemporaryFile(dir=args.signature.parent) as payload:
            payload.write(data)
            payload.flush()
            flags = ['-rawin', '-inkey', key, *public, '-in', payload.name]
            if verifying:
                openssl('pkeyutl', '-verify', *flags, '-sigfile', str(args.signature.resolve(strict=True)))
            else:
                signature = openssl('pkeyutl', '-sign', *flags)
                with args.signature.open('xb') as stream:
                    stream.write(signature)
    except subprocess.CalledProcessError:
        cli.exit(1, 'Signature operation failed: invalid key, signature or signed inputs\n')
    except (OSError, ValueError, TypeError, KeyError, tarfile.TarError) as error:
        cli.exit(1, f'Signature operation failed: {error}\n')
    print(f'{args.purpose} {args.command} succeeded; public key SPKI SHA-256: {hashlib.sha256(pub_der).hexdigest()}')


if __name__ == '__main__':
    main()
