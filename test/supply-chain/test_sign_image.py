import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'infra/supply-chain/sign-image.py'


class SignImageTest(unittest.TestCase):
    def setUp(self):
        scratch = ROOT / '.tmp'
        scratch.mkdir(exist_ok=True)
        tmp = tempfile.TemporaryDirectory(dir=scratch)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.archive = self.root / 'image.tar'
        self.evidence = self.root / 'SHA256SUMS'
        self.evidence.write_text('fixture evidence\n')
        self.config = b'{"os":"linux","architecture":"amd64"}'
        self.image_id = 'sha256:' + hashlib.sha256(self.config).hexdigest()
        self.make_archive()
        self.key = self.make_key('fixture')
        self.signature = self.root / 'fixture.sig'

    def make_key(self, name, algorithm='ED25519'):
        private, public = self.root / (name + '.key'), self.root / (name + '.pub')
        env = {'PATH': os.defpath, 'OPENSSL_CONF': os.devnull}
        subprocess.run(['openssl', 'genpkey', '-algorithm', algorithm, '-out', str(private)], check=True, env=env)
        subprocess.run(['openssl', 'pkey', '-in', str(private), '-pubout', '-out', str(public)], check=True, env=env)
        return private, public

    def make_archive(self, layer=b'fixture layer', count=1):
        names = ['config.json', 'layer.tar', 'manifest.json']
        manifest = [{'Config': names[0], 'RepoTags': [], 'Layers': [names[1]]}] * count
        with tarfile.open(self.archive, 'w') as tar:
            for name, data in zip(names, [self.config, layer, json.dumps(manifest).encode()]):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                tar.addfile(member, io.BytesIO(data))

    def invoke(self, command, *, purpose='fixture', source='1' * 40, image_id=None, key=None):
        signing = command == 'sign'
        return subprocess.run([
            sys.executable, '-B', str(SCRIPT), command, '--purpose', purpose, '--source', source,
            '--image-id', image_id or self.image_id, '--archive', str(self.archive),
            '--evidence-manifest', str(self.evidence), '--signature', str(self.signature),
            '--private-key' if signing else '--trusted-public-key', str(key or self.key[int(not signing)]),
        ], capture_output=True, text=True)

    def succeeds(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)

    def fails(self, result):
        self.assertNotEqual(result.returncode, 0, result.stdout)

    def test_round_trip_rejects_fixture_as_release_wrong_trust_root_and_source(self):
        self.succeeds(self.invoke('sign'))
        self.succeeds(self.invoke('verify'))
        self.fails(self.invoke('verify', purpose='release'))
        self.fails(self.invoke('verify', key=self.make_key('wrong')[1]))
        self.fails(self.invoke('verify', source='2' * 40))
        self.fails(self.invoke('verify', image_id='sha256:' + '2' * 64))
        self.fails(self.invoke('sign'))  # never overwrite an existing signature
        self.succeeds(self.invoke('verify'))

    def test_archive_evidence_and_signature_tampering(self):
        self.succeeds(self.invoke('sign'))
        raw = self.signature.read_bytes()
        self.signature.write_bytes(bytes([raw[0] ^ 1]) + raw[1:])
        self.fails(self.invoke('verify'))
        self.signature.write_bytes(raw)
        self.make_archive(layer=b'other bytes with same config ID')
        self.fails(self.invoke('verify'))
        self.make_archive()
        self.succeeds(self.invoke('verify'))
        self.evidence.write_text('changed evidence\n')
        self.fails(self.invoke('verify'))

    def test_rejects_wrong_image_config_multi_image_and_other_key_types(self):
        self.fails(self.invoke('sign', image_id='sha256:' + '2' * 64))
        self.fails(self.invoke('sign', key=self.make_key('other-algorithm', 'ED448')[0]))
        self.make_archive(count=2)
        self.fails(self.invoke('sign'))
        self.assertFalse(self.signature.exists())
