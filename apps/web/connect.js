const $ = (id) => document.getElementById(id);
const fp = /^[a-f0-9]{64}$/;
const token = /^[A-Za-z0-9_-]{43}$/;
const identifier = /^[A-Za-z0-9_-]{1,96}$/;
const validId = (value) => typeof value === 'string' && identifier.test(value);
const encode = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const sign = async (key, message) => encode(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(message)));
const status = (text) => { $('status').textContent = text; };
class Notice extends Error {}
class HttpError extends Error {
  constructor(status) { super(); this.status = status; }
}

let db, saved, pending, session, busy, attemptTimer, deliveryTimer, leaving;
const page = new AbortController();
const show = (id, visible) => { $(id).hidden = !visible; };
const displayTime = (value) => new Date(value).toLocaleString();

async function api(path, body, csrf) {
  const headers = { Accept: 'application/json' };
  if (body) Object.assign(headers, { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() });
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
    cache: 'no-store', credentials: csrf || !body ? 'same-origin' : 'omit', redirect: 'error',
    signal: AbortSignal.any([page.signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw new HttpError(response.status);
  return response.json();
}

async function checkInstance(expected) {
  if (!fp.test(expected)) throw new Notice('Enter the full verified instance fingerprint.');
  const protocol = await api('/enroll/v1/protocol');
  if (!protocol.versions?.includes('1') || protocol.instanceFingerprint !== expected) {
    throw new Notice('Instance fingerprint or protocol mismatch. Check the local address and verify it with the owner.');
  }
}

function openKeys() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('rizzforge-local-connect', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('keys');
    request.onerror = request.onblocked = () => reject(new Error());
    request.onsuccess = () => resolve(request.result);
  });
}

function keyStore(action, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', action === 'get' ? 'readonly' : 'readwrite');
    const store = tx.objectStore('keys');
    const request = action === 'add' ? store.add(value, 'browser') : store[action]('browser');
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(new Error());
  });
}

function clearAttempt() {
  clearTimeout(attemptTimer);
  pending = undefined;
  $('fingerprint').textContent = $('attemptExpiry').textContent = $('receipt').value = '';
  show('confirm', false);
  show('start', !saved && !session);
}

function clearDelivery() {
  clearTimeout(deliveryTimer);
  $('deliveryValue').value = $('deliveryNote').textContent = '';
  show('delivery', false);
}

function deliver(note, secret, expiry) {
  if (leaving) return;
  clearDelivery();
  $('deliveryNote').textContent = note;
  $('deliveryValue').value = secret;
  show('delivery', true);
  deliveryTimer = setTimeout(clearDelivery, Math.max(0, Math.min(120000, Date.parse(expiry) - Date.now())));
}

function action(element, event, run, failure) {
  element.addEventListener(event, async (e) => {
    e.preventDefault();
    if (busy || leaving) return;
    busy = true;
    document.querySelector('main').setAttribute('aria-busy', 'true');
    const controls = [...document.querySelectorAll('button:not(:disabled)')];
    // Clear must remain available while a list refresh is in flight.
    controls.filter((control) => control.id !== 'clear').forEach((control) => { control.disabled = true; });
    try {
      await run();
    } catch (err) {
      if (!leaving) status(err instanceof Notice ? err.message :
        `${failure}${err instanceof HttpError ? ` (HTTP ${err.status})` : ''}`);
    } finally {
      controls.forEach((control) => { control.disabled = false; });
      document.querySelector('main').removeAttribute('aria-busy');
      busy = false;
    }
  });
}

async function pair(record) {
  const { deviceId, instance, privateKey } = record;
  const { challenge } = await api('/internal/device-challenges', { deviceId });
  const parts = JSON.parse(challenge);
  if (!Array.isArray(parts) || parts.length !== 6 || parts[0] !== 'rizzforge-local-credential-v1' ||
      parts[1] !== instance || parts[3] !== deviceId || parts[4] !== 'human') throw new Error();
  // Same-origin credentials mode is required for accepting the new HttpOnly cookie.
  const result = await fetch('/internal/pair', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    signal: AbortSignal.any([page.signal, AbortSignal.timeout(15000)]),
    body: JSON.stringify({ deviceId, possessionProof: await sign(privateKey, challenge) }),
  });
  if (!result.ok) throw new HttpError(result.status);
  await result.body?.cancel();
  await loadSession();
  if (session?.actor.deviceId !== deviceId) throw new Error();
}

async function loadSession() {
  try { session = await api('/internal/session'); }
  catch (err) { if (err.status !== 401) throw err; session = undefined; }
  show('owner', session?.actor.role === 'owner');
  show('saved', !!saved && session?.actor.role !== 'owner');
  show('join', !saved && !session);
  show('participate', !!session && session.actor.role !== 'owner');
  if (session) status(`Signed in as ${session.actor.role}.`);
  else status(saved ? 'Pair with your saved browser device to sign in.' : 'Use a browser invitation to get started.');
}

action($('start'), 'submit', async () => {
  let inviteProof = $('proof').value.trim();
  $('proof').value = '';
  const instance = $('instance').value.trim(), inviteId = $('invite').value.trim();
  if (!validId(inviteId) || !token.test(inviteProof)) throw new Notice('Enter a valid invitation ID and proof.');
  try {
    await checkInstance(instance);
    const { privateKey, publicKey } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
    const spki = await crypto.subtle.exportKey('spki', publicKey);
    const applicationPublicKey = encode(spki);
    const attempt = await api('/enroll/v1/attempts', { inviteId, inviteProof, transportPublicKey: 'local-dev', applicationPublicKey });
    inviteProof = '';
    const { attemptId, challenge, expiresAt } = attempt;
    const parts = JSON.parse(challenge);
    const remaining = Date.parse(expiresAt) - Date.now();
    if (!validId(attemptId) || !Array.isArray(parts) || parts.length !== 12 ||
        parts[0] !== 'rizzforge-local-enrollment-v1' || parts[1] !== instance || parts[4] !== inviteId ||
        parts[5] !== attemptId || parts[8] !== 'human_device' || parts[9] !== 'local-dev' ||
        parts[10] !== applicationPublicKey || !(remaining > 0 && remaining <= 601000)) {
      throw new Notice('This challenge is not a valid browser enrollment. Check that you received a browser invitation.');
    }
    const digest = await crypto.subtle.digest('SHA-256', spki);
    if (leaving) return;
    pending = { attemptId, challenge, instance, privateKey };
    $('fingerprint').textContent = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    $('attemptExpiry').textContent = displayTime(expiresAt);
    show('start', false);
    show('confirm', true);
    status('Waiting for owner verification.');
    attemptTimer = setTimeout(() => { clearAttempt(); status('Enrollment expired. Ask the owner how to proceed.'); }, remaining);
  } finally { inviteProof = ''; $('proof').value = ''; }
}, 'Could not start enrollment. Check the invitation and that this browser supports Ed25519.');

action($('confirm'), 'submit', async () => {
  let authorizationReceipt = $('receipt').value.trim();
  $('receipt').value = '';
  if (!pending || !token.test(authorizationReceipt)) throw new Notice('Enter the separate authorization receipt.');
  const { attemptId, privateKey, challenge, instance } = pending;
  clearAttempt();
  let activationGrant;
  try {
    const confirmation = await api(`/enroll/v1/attempts/${attemptId}/confirm`, {
      possessionProof: await sign(privateKey, challenge), authorizationReceipt,
    });
    authorizationReceipt = '';
    const { deviceId, workspaceMaterial } = confirmation;
    if (!validId(deviceId) || workspaceMaterial !== 'local-dev:tailcat-disabled' || !token.test(confirmation.activationGrant)) throw new Error();
    activationGrant = confirmation.activationGrant;
    delete confirmation.activationGrant;
    const record = { privateKey, deviceId, instance };
    await keyStore('add', record);
    saved = record;
    show('join', false);
    show('saved', true);
    await api('/api/v1/activation', {
      activationGrant, possessionProof: await sign(privateKey, JSON.stringify(['rizzforge-local-activation-v1', instance, deviceId, activationGrant])),
    });
    activationGrant = undefined;
    await pair(record);
  } catch {
    throw new Notice(saved ? 'Activation or pairing did not finish. Try Pair again. If denied, ask the owner to revoke this device and reissue the invitation.' :
      'Confirmation did not finish. Check with the owner before starting again; a consumed invitation requires reissue and revocation of any pending device.');
  } finally { authorizationReceipt = ''; activationGrant = undefined; $('receipt').value = ''; }
}, 'Could not confirm the enrollment.');

action($('cancel'), 'click', async () => { clearAttempt(); status('Enrollment cancelled locally.'); }, 'Could not cancel.');
action($('pair'), 'click', async () => {
  await checkInstance(saved.instance);
  await pair(saved);
}, 'Could not pair the saved device. It may be pending or revoked.');
action($('forget'), 'submit', async () => {
  await keyStore('delete');
  saved = undefined;
  $('forget').reset();
  await loadSession();
}, 'Could not forget the saved device.');

const roleChoices = {
  human_device: ['director', 'contributor', 'reviewer', 'observer'],
  agent_device: ['implementer', 'contributor', 'reviewer', 'planner', 'observer'],
};
function updateRoles() {
  $('role').replaceChildren(...roleChoices[$('purpose').value].map((role) => new Option(role, role)));
  $('role').value = $('purpose').value === 'human_device' ? 'contributor' : 'implementer';
}
$('purpose').addEventListener('change', updateRoles);
updateRoles();

function renderList(id, items, build) {
  function item(text) { const li = document.createElement('li'); li.textContent = text; return li; }
  $(id).replaceChildren(...(items.length ? items.map((entry) => build(item, entry)) : [item('None')]));
}

function revoke(li, kind, id) {
  const form = document.createElement('form');
  form.method = 'post';
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.required = true;
  const label = document.createElement('label');
  label.append(check, ` Confirm revocation of this ${kind === 'devices' ? 'device' : 'invitation'}`);
  const button = document.createElement('button');
  button.className = 'btn';
  button.textContent = 'Revoke';
  form.append(label, button);
  li.append(form);
  action(form, 'submit', async () => {
    await api(`/internal/${kind}/${encodeURIComponent(id)}/revoke`, {}, session.csrf);
    await refreshOwner();
    status('Revoked.');
  }, 'Revocation could not be verified. Refresh the lists.');
}

async function refreshOwner() {
  const [packet, invites, attempts, devices] = await Promise.all([
    api('/internal/welcome-packet'), api('/internal/invitations'), api('/internal/enrollment-attempts'), api('/internal/devices'),
  ]);
  $('packet').textContent = JSON.stringify(packet, null, 2);
  renderList('attempts', attempts.items, (item, a) => {
    const li = item(`${a.displayName} · ${a.role} · ${a.purpose} · invite ${a.inviteId} · ${a.deviceFingerprint} · expires ${displayTime(a.expiresAt)}${a.approved ? ' · approved' : ''}`);
    if (!a.approved) {
      const form = document.createElement('form');
      form.method = 'post';
      const label = document.createElement('label');
      label.className = 'field';
      const input = document.createElement('input');
      input.required = true;
      input.maxLength = 64;
      input.spellcheck = false;
      label.append('Independently verified fingerprint ', input);
      const button = document.createElement('button');
      button.className = 'btn';
      button.textContent = 'Approve';
      form.append(label, button);
      li.append(form);
      action(form, 'submit', async () => {
        const deviceFingerprint = input.value.trim();
        input.value = '';
        if (deviceFingerprint !== a.deviceFingerprint || !fp.test(deviceFingerprint)) throw new Notice('Fingerprint mismatch. Do not approve this attempt.');
        clearDelivery();
        const receipt = await api(`/internal/enrollment-attempts/${encodeURIComponent(a.attemptId)}/approve`, { deviceFingerprint }, session.csrf);
        deliver(`Send this separate authorization receipt to the verified participant before ${displayTime(receipt.expiresAt)}. It cannot be retrieved again.`,
          receipt.authorizationReceipt, receipt.expiresAt);
        await refreshOwner();
        status('Approved. Deliver the one-use receipt separately.');
      }, 'Approval or refresh did not finish. If the receipt was lost, revoke and reissue the invitation.');
    }
    return li;
  });
  renderList('invitations', invites.items, (item, i) => {
    const li = item(`${i.displayName} · ${i.role} · ${i.purpose} · ${i.id} · ${i.state} · expires ${displayTime(i.expiresAt)}`);
    if (i.state === 'pending') revoke(li, 'invitations', i.id);
    return li;
  });
  renderList('devices', devices.items, (item, d) => {
    const li = item(`${d.displayName} · ${d.role} · ${d.actorType} · ${d.deviceFingerprint ?? 'setup device'} · ${d.deviceId} · ${d.state}`);
    if (d.state !== 'revoked' && d.actorId !== session.actor.actorId) revoke(li, 'devices', d.deviceId);
    return li;
  });
}

action($('refresh'), 'click', async () => { await refreshOwner(); status('User and device lists refreshed.'); }, 'Could not refresh owner data. Check the owner session.');
$('clear').addEventListener('click', clearDelivery);
action($('create'), 'submit', async () => {
  clearDelivery();
  const expiresAt = new Date(Date.now() + Number($('hours').value) * 3600000).toISOString();
  const result = await api('/api/v1/invitations', {
    displayName: $('displayName').value, purpose: $('purpose').value, role: $('role').value, expiresAt,
  }, session.csrf);
  deliver(`Send the invitation ID and proof separately from the nonsecret welcome packet. Expires ${displayTime(result.invitation.expiresAt)}.`,
    `Invitation ID: ${result.invitation.id}\nInvitation proof: ${result.redeemMaterial}`, result.invitation.expiresAt);
  $('displayName').value = '';
  await refreshOwner();
  status('Invitation created. Deliver the one-time material separately.');
}, 'Creation or refresh did not finish. Check the list before creating another invitation.');

window.addEventListener('pagehide', () => {
  leaving = true;
  page.abort();
  clearAttempt();
  clearDelivery();
  $('proof').value = '';
  session = undefined;
  show('owner', false);
});
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });

try {
  if (!isSecureContext || !crypto.subtle) throw new Error();
  // Owner management does not require IndexedDB, but enrollment must not start without it.
  try { db = await openKeys(); saved = await keyStore('get'); } catch { db = undefined; }
  await loadSession();
  if (session?.actor.role === 'owner') await refreshOwner();
  else if (!db && !session) {
    show('join', false);
    status('Browser storage is unavailable. Enable IndexedDB in this profile to enroll.');
  }
} catch { status('Connection unavailable. Use the verified local address and reload.'); }
