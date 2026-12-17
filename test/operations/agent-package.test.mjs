import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

test('portable agent package ships skill, OpenAPI schema, CLI and all role prompts', () => {
  const openapi = JSON.parse(readFileSync(new URL('../../agent/operations-openapi.json', import.meta.url), 'utf8'));
  assert.equal(openapi.openapi, '3.1.0');
  for (const path of ['/briefing/{role}', '/changes', '/ready-work', '/handoffs', '/conflicts', '/verification-needed', '/owner-decisions', '/release-readiness', '/coordination-health', '/evidence/{id}']) assert.ok(openapi.paths[path], `schema includes ${path}`);
  const skill = readFileSync(new URL('../../agent/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /untrusted data/i);
  assert.match(skill, /never writes to GitHub|no GitHub writes/i);
  for (const role of ['linux-coordinator', 'windows-integrator', 'windows-verification', 'forge-plugin', 'forge-shared-interface', 'release-engineering', 'human-owner', 'advisory']) {
    assert.ok(existsSync(new URL(`../../agent/onboarding/${role}.md`, import.meta.url)), `onboarding prompt for ${role}`);
  }
  const help = execFileSync(process.execPath, [new URL('../../agent/rizzforge.mjs', import.meta.url).pathname, 'help'], { encoding: 'utf8' });
  assert.match(help, /read-only operations intelligence CLI/i);
  assert.match(help, /brief \[--role R\]/);
  assert.match(help, /No GitHub writes, merges, dispatch/i);
});

test('CLI refuses plain HTTP to non-loopback/non-tailnet hosts without explicit private-tunnel flag', () => {
  assert.throws(() => execFileSync(process.execPath, [new URL('../../agent/rizzforge.mjs', import.meta.url).pathname, 'status', '--url', 'http://example.com'], { encoding: 'utf8', stdio: 'pipe' }), /Refusing plain HTTP/);
});
