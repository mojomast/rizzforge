// Local synthetic harness. The product wiring belongs in the shared app server.
import pg from 'pg';
import {initContributorSchema,requireContributorActor,startContributorIngress} from '../../apps/api/transport/contributor.mjs';
import {authenticatedFixture} from '../../test/transport/contributor-fixture.mjs';

const pool = new pg.Pool({connectionString:process.env.DATABASE_URL,max:8,connectionTimeoutMillis:1800});
const migrations = new pg.Pool({connectionString:process.env.MIGRATION_DATABASE_URL,max:1});
try {
  await initContributorSchema(pool,migrations);
  await migrations.end();
  const server = await startContributorIngress({pool,configFile:process.argv[2],dispatch:authenticatedFixture(pool,requireContributorActor)});
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{
    server.closeAllConnections();
    server.close(()=>pool.end());
  });
  console.log('contributor rehearsal ready');
} catch {
  console.error('contributor rehearsal failed');
  process.exit(1);
}
