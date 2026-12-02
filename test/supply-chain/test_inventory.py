import base64
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'infra/supply-chain'))
import inventory
from audit import debian_report


def lock(**attributes):
    return json.dumps({'lockfileVersion': 3, 'packages': {
        '': {}, 'node_modules/@example/tool': {
            'version': '1.2.3', 'resolved': 'https://registry.npmjs.org/example/-/example-1.2.3.tgz',
            'integrity': 'sha512-' + base64.b64encode(bytes(64)).decode(), **attributes,
        },
    }}).encode()


class InventoryTest(unittest.TestCase):
    def test_enumerate_committed_nested_client_lock_and_do_not_double_count_build_cache(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(inventory, 'ROOT', Path(tmp)):
            inventory.run('git', 'init', '-q')
            for name in ('package-lock.json', 'apps/planner/package-lock.json', 'apps/draft-client/package-lock.json'):
                path = Path(tmp, name)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(lock())
            inventory.run('git', 'add', '.')
            inventory.run('git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
                          '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture')
            Path(tmp, 'node_modules').mkdir()
            Path(tmp, 'node_modules/package-lock.json').write_bytes(lock())
            self.assertEqual(inventory.npm_locks('HEAD'), [
                'apps/draft-client/package-lock.json', 'apps/planner/package-lock.json', 'package-lock.json'])

    def test_reconcile_presence_and_reject_drift(self):
        root = 'package-lock.json'
        src = {root: lock(), 'apps/draft-client/package-lock.json': lock()}
        loc = 'node_modules/@example/tool'
        snapshot = {'locks': {root: inventory.sha(src[root])},
                    'npm': {loc: {'name': '@example/tool', 'version': '1.2.3'}}}
        rows = inventory.reconcile_npm(src, snapshot)
        self.assertEqual([(r['location'], r['installed']) for r in rows], [
            ('apps/draft-client/' + loc, False), (loc, True)])
        snapshot['npm'][loc]['version'] = '2.0.0'
        with self.assertRaisesRegex(ValueError, 'does not match lock'):
            inventory.reconcile_npm(src, snapshot)
        snapshot['npm'].clear()
        with self.assertRaisesRegex(ValueError, 'Required npm dependency missing'):
            inventory.reconcile_npm(src, snapshot)
        snapshot['locks'][root] = 'wrong'
        with self.assertRaisesRegex(ValueError, 'lockfiles differ'):
            inventory.reconcile_npm(src, snapshot)

    def test_notice_extraction_verifies_tarball_and_ignores_link(self):
        import hashlib
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode='w:gz') as tar:
            data = b'fixture license'
            notice = tarfile.TarInfo('fixture/LICENSE')
            notice.size = len(data)
            tar.addfile(notice, io.BytesIO(data))
            link = tarfile.TarInfo('fixture/NOTICE')
            link.type = tarfile.SYMTYPE
            link.linkname = '/etc/passwd'
            tar.addfile(link)
        row = dict(name='fixture', version='1.0.0', checksum=hashlib.sha512(archive.getvalue()).hexdigest())
        with tempfile.TemporaryDirectory() as tmp, patch.object(inventory, 'WORK', Path(tmp)):
            path = Path(tmp, 'npm-cache', row['checksum'] + '.tgz')
            path.parent.mkdir()
            path.write_bytes(archive.getvalue())
            self.assertEqual(inventory.npm_notices(row, False), [('fixture/LICENSE', data)])
            path.write_bytes(b'corrupted')
            with self.assertRaisesRegex(ValueError, 'SHA-512 mismatch'):
                inventory.npm_notices(row, False)

    def test_debian_versions_use_source_epoch_and_suite_not_binary_version(self):
        def deb(name, version):
            return dict(kind='deb', source=name, sourceVersion=version, location=f'{name}:amd64')

        def cve(state, fixed=None):
            return {'releases': {'bookworm': {'status': state, 'fixed_version': fixed}}}

        inv = {'metadata': {'suite': 'bookworm', 'distro': 'debian'},
               'components': [deb('sample', '1:2.0-1'), deb('postgresql-17', '17.12-1.pgdg12+1')]}
        tracker = {'sample': {'open': cve('open'), 'fixed': cve('resolved', '0:9.0'),
                              'affected': cve('resolved', '1:2.0-2'), 'unaffected': cve('resolved', '0'),
                              'unknown': cve('undetermined')}, 'postgresql-17': {'other': cve('open')}}
        report = debian_report(inv, tracker)
        self.assertEqual([f['id'] for f in report['findings']], ['affected', 'open'])
        self.assertEqual([f['id'] for f in report['undetermined']], ['unknown'])
        self.assertEqual(report['excluded_pgdg'], ['postgresql-17:amd64'])


if __name__ == '__main__':
    unittest.main()
