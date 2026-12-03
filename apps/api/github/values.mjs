export const decimal = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
export const positiveInt = value => Number.isSafeInteger(value) && value > 0;
export const providerId = value => positiveInt(value) ? String(value) : null;
export const checkName = value => typeof value === 'string' && value.length <= 256 &&
  value.length > 0 && value.trim() === value && !/[\p{C}]/u.test(value);
export const sha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
export const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const method = value => ['merge', 'squash', 'rebase'].includes(value);
export const tokenId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
export const baseRef = value => typeof value === 'string' && value.length <= 256 &&
  value.split('/').every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part) &&
    !part.endsWith('.') && !part.endsWith('.lock') && !part.includes('..'));
export const utc = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : NaN;
};
