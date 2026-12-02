import pg from 'pg';
import {alice, ctx, draftCall} from './fixtures.mjs';

const pool = new pg.Pool({connectionString: process.env.SYNC_TEST_DATABASE_URL});
try {
  const diff = await draftCall(pool, ctx('studioDraftRead', alice, {stateVector: process.argv[2]}));
  process.stdout.write(JSON.stringify(diff));
} finally { await pool.end(); }
