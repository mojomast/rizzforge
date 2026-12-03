import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const fingerprint = value => createHash('sha256').update(value).digest('hex');
export function containsKnownMaterial(text, inventory) {
  const sizes = [...new Set(inventory.map(({ size }) => size))];
  const digests = new Set(inventory.map(({ digest }) => digest));
  for (const run of text.matchAll(/[A-Za-z0-9_-]+/g)) {
    for (const size of sizes) {
      for (let i = 0; i <= run[0].length - size; i++) {
        if (digests.has(fingerprint(run[0].slice(i, i + size)))) return true;
      }
    }
  }
  return false;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [manifest, ...paths] = process.argv.slice(2);
    const inventory = JSON.parse(readFileSync(manifest, 'utf8'));
    if (!Array.isArray(inventory) || !inventory.length || !paths.length ||
        inventory.some(({ size, digest }) => ![43, 64, 86].includes(size) || !/^[0-9a-f]{64}$/.test(digest))) {
      throw Error('invalid inventory');
    }
    if (paths.some(path => containsKnownMaterial(readFileSync(path, 'utf8'), inventory))) {
      console.error('FAIL: known fixture material found in captured diagnostics (not printed)');
      process.exitCode = 1;
    } else console.log('PASS: known fixture material absent from captured diagnostics');
  } catch {
    console.error('FAIL: diagnostics or fingerprint inventory unavailable');
    process.exitCode = 1;
  }
}
