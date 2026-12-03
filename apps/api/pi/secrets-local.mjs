import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

const keyFile = '/run/secrets/rizzforge-pi-key';
const algorithm = 'aes-256-gcm';
const ivBytes = 12;
const tagBytes = 16;

// Don't read keys from process environment, store them in the database, or
// cache them across requests. Treat missing/invalid file as unavailable.
export async function readMasterKey() {
  const bytes = Buffer.alloc(33);
  let file;
  let valid = false;
  try {
    file = await open(keyFile, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!(await file.stat()).isFile()) return null;
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== 32) return null;
    valid = true;
    return bytes.subarray(0, 32);
  } catch {
    return null;
  } finally {
    if (!valid) bytes.fill(0);
    await file?.close().catch(() => {});
  }
}

const aad = ({ workspaceId, profileId, credentialVersion }) =>
  Buffer.from(JSON.stringify(['rizzforge.pi.credential.v1', workspaceId, profileId, credentialVersion]));

export function sealCredential(key, binding, value) {
  const iv = randomBytes(ivBytes);
  const cipher = createCipheriv(algorithm, key, iv, { authTagLength: tagBytes });
  cipher.setAAD(aad(binding));
  const input = Buffer.from(value, 'utf8');
  try {
    const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  } finally { input.fill(0); }
}

// Authenticate the binding locally without returning plaintext to any caller.
export function credentialAvailable(key, binding, sealed) {
  if (!key || !Buffer.isBuffer(sealed) || sealed.length <= ivBytes + tagBytes) return false;
  let plaintext;
  try {
    const decipher = createDecipheriv(algorithm, key, sealed.subarray(0, ivBytes), { authTagLength: tagBytes });
    decipher.setAAD(aad(binding));
    decipher.setAuthTag(sealed.subarray(ivBytes, ivBytes + tagBytes));
    plaintext = decipher.update(sealed.subarray(ivBytes + tagBytes));
    decipher.final().fill(0);
    return true;
  } catch { return false; }
  finally { plaintext?.fill(0); }
}
