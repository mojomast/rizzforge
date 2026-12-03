import io
import hashlib
from pathlib import Path
import runpy
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'infra/supply-chain'))
from inventory import LEGAL
from notices import legal_path, npm_legal, npm_pins, npm_scope, sha, upstream_notice

BUNDLE = runpy.run_path(str(Path(sys.path[0]) / 'bundle-notices.py'))


class NoticeTest(unittest.TestCase):
    def test_exact_artifact_binding(self):
        group = dict(version='1.2.3', artifacts={'fixture': 'a' * 128})
        pins = npm_pins(dict(version=1, npm=[group]))
        self.assertIs(pins['fixture', '1.2.3', 'a' * 128], group)
        self.assertNotIn(('fixture', '1.2.4', 'a' * 128), pins)
        self.assertNotIn(('fixture', '1.2.3', 'b' * 128), pins)
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            npm_pins(dict(version=1, npm=[group, group]))

    def test_native_packed_and_upstream_provenance(self):
        origin = dict(repo='example/project', commit='a' * 40, basis='fixture')
        text = b'Synthetic legal text\n'
        pin = dict(packed={'package/README.md': sha(text)},
                   upstream=dict(origin, files={'LICENSE': sha(text)}))
        packed = [('package/README.md', text), ('package/THIRD_PARTY_NOTICES/example-LICENSE', text)]
        row = dict(name='fixture', checksum='b' * 128, download='https://registry.npmjs.org/example.tgz')
        with tempfile.TemporaryDirectory() as tmp, patch('notices.build_opener') as opener:
            cache = Path(tmp)
            with self.assertRaisesRegex(ValueError, 'Missing cached upstream notice'):
                npm_legal(row, packed, pin, cache, False)
            opener.assert_not_called()
            opener.return_value.open.return_value = io.BytesIO(text)
            first = npm_legal(row, packed, pin, cache, True)
            opener.return_value.open.assert_called_once_with(
                f'https://raw.githubusercontent.com/example/project/{origin["commit"]}/LICENSE', timeout=60)
            self.assertEqual([p['type'] for _, _, p in first], ['npm-tarball', 'npm-tarball', 'upstream-source'])
            self.assertEqual(first[2][2]['commit'], origin['commit'])
            self.assertEqual(npm_legal(row, packed, pin, cache, False), first)
            opener.return_value.open.assert_called_once()
            with self.assertRaisesRegex(ValueError, 'in-package notice SHA-256 mismatch'):
                npm_legal(row, packed + [packed[0]], pin, cache, False)
            next(cache.iterdir()).write_bytes(b'tampered')
            with self.assertRaisesRegex(ValueError, 'upstream notice SHA-256 mismatch'):
                npm_legal(row, packed, pin, cache, True)
            opener.return_value.open.assert_called_once()

    def test_unpinned_source_and_bad_response_rejected(self):
        with tempfile.TemporaryDirectory() as tmp, patch('notices.build_opener') as opener:
            cache = Path(tmp)
            origin = dict(repo='example/project', commit='a' * 40, basis='fixture')
            for where, path in [(dict(origin, commit='main'), 'LICENSE'),
                                (dict(origin, repo='evil.invalid/project?x'), 'LICENSE'),
                                (origin, '../LICENSE'), (origin, '/LICENSE')]:
                with self.assertRaisesRegex(ValueError, 'Invalid upstream notice pin'):
                    upstream_notice(cache, True, where, path, 'b' * 64)
            opener.assert_not_called()
            opener.return_value.open.return_value = io.BytesIO(b'bad response')
            with self.assertRaisesRegex(ValueError, 'SHA-256 mismatch'):
                upstream_notice(cache, True, origin, 'LICENSE', 'b' * 64)
            self.assertEqual(list(cache.iterdir()), [])

    def test_distinct_upstream_origins_can_have_same_filename(self):
        first = dict(repo='example/main', commit='a' * 40, basis='provenance', files={'LICENSE': '1' * 64})
        second = dict(repo='example/vendored', commit='b' * 40, basis='copied-source', files={'LICENSE': '2' * 64})
        with patch('notices.upstream_notice', side_effect=[(b'first', first), (b'second', second)]) as resolve:
            self.assertEqual(npm_legal(dict(name='fixture'), [], dict(upstream=first,
                             supplementary_upstream=[second]), None, False),
                             [('LICENSE', b'first', first), ('LICENSE', b'second', second)])
            self.assertEqual([c.args[-1] for c in resolve.call_args_list], ['1' * 64, '2' * 64])

    def test_legal_directory_and_path_restrictions(self):
        self.assertTrue(legal_path('package/THIRD_PARTY_NOTICES/example-LICENSE', LEGAL))
        self.assertFalse(legal_path('package/../LICENSE', LEGAL))
        self.assertFalse(legal_path('/etc/LICENSE', LEGAL))
        self.assertFalse(legal_path('package/README.md', LEGAL))

    def test_scope_only_for_reviewed_build_inputs(self):
        lock = 'fixture/package-lock.json'
        location = 'fixture/node_modules/@esbuild/linux-x64'
        document = dict(esbuild_scope=dict(lock=lock, lock_sha256='L', dockerfile_sha256='D', build_only=[location]))
        row = dict(installed=False, lock=lock, location=location, name='@esbuild/linux-x64')
        pin = dict(upstream=dict(repo='evanw/esbuild'))
        inputs = {lock: 'L', 'Dockerfile': 'D'}
        self.assertEqual(npm_scope(row, pin, inputs, document), 'build-only')
        self.assertEqual(npm_scope(dict(row, installed=True), pin, inputs, document), 'shipped')
        self.assertEqual(npm_scope(dict(row, location=location + '2'), pin, inputs, document), 'absent')
        self.assertEqual(npm_scope(row, pin, dict(inputs, Dockerfile='changed'), document), 'not-observed')


class BundleNoticesTest(unittest.TestCase):
    def test_composition_uses_positive_output_bytes_and_no_externals(self):
        build = BUNDLE['contributors']
        output = dict(bytes=3, entryPoint='apps/web/draft-src.js', imports=[],
                      inputs={'present.js': {'bytesInOutput': 2}, 'shaken.js': {'bytesInOutput': 0}})
        meta = dict(inputs={p: {} for p in output['inputs']}, outputs={'<stdout>': output})
        self.assertEqual(build(meta, b'JS!'), {'present.js': 2})
        with self.assertRaisesRegex(ValueError, 'Unexpected draft output'):
            build(meta, b'different bytes')
        output['imports'] = [{'path': 'external-lib', 'external': True}]
        with self.assertRaisesRegex(ValueError, 'external imports'):
            build(meta, b'JS!')

    def test_notice_and_contributing_bytes_bound_to_locked_artifact(self):
        collect = BUNDLE['read_artifact']
        text = b'Synthetic license for fixture\n'
        file = b'export const fixture = true;\n'
        with tempfile.TemporaryDirectory() as tmp, patch.dict(collect.__globals__['LICENSES'],
                                                               fixture=('package/LICENSE', sha(text))):
            stage = Path(tmp)
            tgz = stage / 'artifact.tgz'
            with tarfile.open(tgz, 'w:gz') as tar:
                for path, data in [('package/LICENSE', text), ('package/file.js', file)]:
                    info = tarfile.TarInfo(path)
                    info.size = len(data)
                    tar.addfile(info, io.BytesIO(data))
            row = dict(name='fixture', location='node_modules/fixture',
                       checksum=hashlib.sha512(tgz.read_bytes()).hexdigest())
            source = row['location'] + '/file.js'
            (stage / source).parent.mkdir(parents=True)
            (stage / source).write_bytes(file)
            self.assertEqual(collect(row, tgz, [source], stage), ('package/LICENSE', text))
            (stage / source).write_bytes(b'tampered')
            with self.assertRaisesRegex(ValueError, 'differs from locked tarball'):
                collect(row, tgz, [source], stage)
            tgz.write_bytes(b'tampered')
            with self.assertRaisesRegex(ValueError, 'SHA-512 mismatch'):
                collect(row, tgz, [source], stage)
