import { isId } from '../domain.mjs';

// Sealed subset of the parity editor's text grammar. This does not resolve IDs,
// read a projection, or construct a command. Local actions (inspect/focus/export)
// are not suggestions. Only the editor may resolve scope, eligibility and CAS.
const id = value => isId(value) && !['constructor', 'prototype'].includes(value);
const bounded = (value, min, max) => Number.isSafeInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
const patterns = [
  [/^arrange(?: (?:the )?map)?$/i],
  [/^(?:pin|unpin|ungroup|remove|delete|promote) (\S+)$/i, id],
  [/^undo(?: (\S+))?$/i, key => key === undefined || id(key)],
  [/^move (?:node|map|shape|sketch) (\S+) to (-?\d+) *[, ] *(-?\d+)$/i,
    (key, x, y) => id(key) && bounded(x, -100_000, 100_000) && bounded(y, -100_000, 100_000)],
  [/^resize (\S+) to (\d+) *[x, ] *(\d+)$/i,
    (key, w, h) => id(key) && bounded(w, 1, 4096) && bounded(h, 1, 4096)],
  [/^add (?:note|rectangle|ellipse)(?: *: *.*)?$/i],
  [/^label (\S+) *: *.*$/i, id],
  [/^(?:link|arrow) (\S+) to (\S+)(?: *: *.*)?$/i, (from, to) => id(from) && id(to) && from !== to],
  [/^group (\S+) as (\S+)$/i, (key, group) => id(key) && id(group)],
  [/^propose (\S+) (?:depends_on|implements|verifies|derived_from|decorative) (\S+)$/i,
    (from, to) => id(from) && id(to) && from !== to],
];

export function suggestCanvasRequest(text) {
  if (typeof text !== 'string' || text.length > 1200 ||
      /[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) ||
      /\/\/|\b(?:www\.|https?:|ftp:|file:|data:|javascript:|mailto:|tel:|blob:)/i.test(text)) return undefined;
  const request = text.trim();
  for (const [pattern, valid] of patterns) {
    const match = pattern.exec(request);
    if (match && (!valid || valid(...match.slice(1)))) return request;
  }
}
