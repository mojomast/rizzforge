'use strict';

// Executed inside the local production image, with no mounts or network.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const bytes = (file) => fs.existsSync(file) ? fs.readFileSync(file).toString('base64') : null;
const dirs = (p) => fs.readdirSync(p, { withFileTypes: true });
const os = Object.fromEntries(fs.readFileSync('/etc/os-release', 'utf8').trim().split('\n')
  .filter(line => /^[A-Z_]+=/.test(line)).map(line => line.match(/^([^=]+)=(.*)$/).slice(1)));

const dpkg = execFileSync('dpkg-query', ['-W', '-f',
  '${db:Status-Status}\t${binary:Package}\t${Package}\t${Version}\t${Architecture}\t${source:Package}\t${source:Version}\n',
], { encoding: 'utf8' }).trim().split('\n').map(line => line.split('\t'))
  .filter(([state]) => state === 'installed')
  .map(([, binary, name, version, arch, source, sourceVersion]) => ({
    name, version, arch, source, sourceVersion,
    notice: bytes(`/usr/share/doc/${binary}/copyright`) ?? bytes(`/usr/share/doc/${name}/copyright`),
  }));

const npm = {}, locks = {};
function modules(p) {
  for (const e of dirs(p)) {
    if (e.name.startsWith('.')) continue;
    const location = `${p}/${e.name}`;
    if (e.isSymbolicLink()) throw new Error(`Unsupported symlink: ${location}`);
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('@')) modules(location);
    else {
      const { name, version } = JSON.parse(fs.readFileSync(`${location}/package.json`, 'utf8'));
      npm[location.slice(5)] = { name, version };
      if (fs.existsSync(`${location}/node_modules`)) modules(`${location}/node_modules`);
    }
  }
}
function walk(p) {
  for (const e of dirs(p)) {
    const location = `${p}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name === 'node_modules') modules(location);
      else walk(location);
    } else if (e.name === 'package-lock.json') locks[location.slice(5)] = hash(location);
  }
}
walk('/app');
const common = Object.fromEntries(dirs('/usr/share/common-licenses')
  .filter(e => e.isFile() || e.isSymbolicLink())
  .map(e => [e.name, bytes(`/usr/share/common-licenses/${e.name}`)]).filter(([, text]) => text));
console.log(JSON.stringify({
  distro: os.ID.replaceAll('"', ''), suite: os.VERSION_CODENAME.replaceAll('"', ''),
  node: { version: process.versions.node, sha256: hash(process.execPath) }, dpkg, npm, locks, common,
}));
