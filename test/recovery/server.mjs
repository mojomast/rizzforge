// Synthetic fixture only. The production image uses apps/api/server.mjs.
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
function sql(statement, url = process.env.DATABASE_URL) {
  return exec('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', statement, url], { timeout: 5000 });
}

await sql(`
  CREATE TABLE IF NOT EXISTS fixture_counter (project text PRIMARY KEY, seq bigint NOT NULL);
  CREATE TABLE IF NOT EXISTS fixture_events (project text, seq bigint, payload text, PRIMARY KEY (project, seq));
  INSERT INTO fixture_counter VALUES ('synthetic', 0) ON CONFLICT DO NOTHING;
  GRANT SELECT, UPDATE ON fixture_counter TO rizzforge;
  GRANT SELECT, INSERT ON fixture_events TO rizzforge;
  CREATE OR REPLACE FUNCTION fixture_publish(value text) RETURNS bigint LANGUAGE sql AS $$
    WITH bumped AS (UPDATE fixture_counter SET seq = seq + 1 WHERE project = 'synthetic' RETURNING project, seq)
    INSERT INTO fixture_events SELECT project, seq, value FROM bumped RETURNING seq
  $$;
`, process.env.MIGRATION_DATABASE_URL);

const server = createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/livez') return response.end('fixture live\n');
    if (request.method === 'GET' && request.url === '/readyz') {
      await sql('SELECT 1');
      return response.end('fixture ready\n');
    }
    if (request.method === 'POST' && request.url === '/seed') {
      for (const [file, bytes] of [['fixture-artifact.txt', 'synthetic artifact\n'], ['fixture-identity.txt', 'synthetic identity\n']]) {
        await writeFile(join(process.env.RIZZFORGE_DATA, file), bytes, { flag: 'wx', mode: 0o600 });
      }
      const { stdout } = await sql("SELECT fixture_publish('acknowledged')");
      return response.end(stdout);
    }
    response.writeHead(404).end();
  } catch {
    response.writeHead(503).end('fixture operation failed\n');
  }
});
process.on('SIGTERM', () => server.close(() => console.log('recovery fixture: drained')));
server.listen(Number(process.env.PORT), '0.0.0.0');
