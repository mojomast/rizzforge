// Role addressing lives in actionable-subjects.mjs so the independent offline
// regression harness can evaluate that module in isolation without relative imports.
export { roleAliases, mentionsRoleAliases, extractRequestedReceivers } from './actionable-subjects.mjs';
