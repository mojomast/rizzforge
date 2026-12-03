// Executed in the offline import container; input bytes arrive only on stdin.
const fs = require('node:fs');
const dir = '/import';
try {
  const input = Buffer.alloc(8 + 1024 + 8192 + 1);
  let n = 0;
  while (n < input.length) {
    const count = fs.readSync(0, input, n, input.length - n, null);
    if (!count) break;
    n += count;
  }
  if (n < 8) throw new Error();
  const key = input.readUInt32BE(0), grant = input.readUInt32BE(4);
  if (key < 1 || key > 1024 || grant < 1 || grant > 8192 || n !== 8 + key + grant || fs.readdirSync(dir).length) throw new Error();
  fs.chmodSync(dir, 0o700);
  for (const [name, bytes] of [['key', input.subarray(8, 8 + key)], ['grant', input.subarray(8 + key, n)]]) {
    const fd = fs.openSync(`${dir}/opencode-go-${name}`, 'wx', 0o400);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fchmodSync(fd, 0o400);
      fs.fchownSync(fd, 999, 999);
    } finally { fs.closeSync(fd); }
  }
  fs.chmodSync(dir, 0o711);
} catch {
  process.exitCode = 1;
}
