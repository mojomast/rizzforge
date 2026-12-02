// Synthetic operator only; no secrets accepted on the command line or emitted.
import {readFile} from 'node:fs/promises';
import pg from 'pg';
const [action, schema, ...args] = process.argv.slice(2);
const pool = new pg.Pool({connectionString: process.env.T02_TEST_MIGRATION_URL, connectionTimeoutMillis: 3000});
try {
  if (!/^t02_[0-9a-f]{16}$/.test(schema)) throw Error();
  if (action === 'create') await pool.query(`CREATE SCHEMA ${schema}; GRANT USAGE ON SCHEMA ${schema} TO rizzforge;`);
  await pool.query(`SET search_path TO ${schema}`);
  if (action === 'init') {
    await pool.query(await readFile('apps/api/transport/schema.sql','utf8'));
    await pool.query('GRANT SELECT ON identity_tailcat_bindings TO rizzforge');
  }
  if (action === 'approve') {
    let sql = await readFile('apps/api/transport/approve.sql','utf8');
    for (const [i,name] of ['workspace_id','device_id','node_key','application_fingerprint'].entries()) sql=sql.replaceAll(`:'${name}'`,`$${i+1}`);
    if ((await pool.query(sql,args)).rowCount !== 1) throw Error();
  }
  if (action === 'revoke') {
    if ((await pool.query(`UPDATE identity_tailcat_bindings SET revoked_at=clock_timestamp() WHERE device_id=$1`,args)).rowCount !== 1) throw Error();
  }
  if (action === 'drop') await pool.query(`DROP SCHEMA ${schema} CASCADE`);
} catch {
  console.error('t02 fixture database action failed');
  process.exitCode=1;
} finally { await pool.end(); }
