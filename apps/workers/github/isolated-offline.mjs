// Opt-in offline worker CLI. The database exposes only fence and recovery
// capabilities to this peer identity; this entry point has no broker/provider.
import pg from 'pg';

const [verb,w,p,id,rev,...extra]=process.argv.slice(2);
const valid=s=>typeof s==='string'&&/^[A-Za-z0-9][\w-]{0,95}$/.test(s);
const recover=verb==='recover'&&id===undefined&&rev===undefined;
if(!valid(w)||!valid(p)||extra.length||!(recover||(verb==='fence'&&valid(id)&&/^\d{1,9}$/.test(rev)&&Number(rev)>0))){
  console.error('Usage: recover WORKSPACE PROJECT | fence WORKSPACE PROJECT INTENT EXPECTED_REVISION');
  process.exitCode=2;
}else{
  const pool=new pg.Pool({host:'/run/rizzforge-worker-pg',port:5432,database:'rizzforge',user:'rf_offline_worker',
    ssl:false,max:1,connectionTimeoutMillis:3000,statement_timeout:8000,lock_timeout:5000});
  try{
    const fence=async(id,revision)=>(await pool.query('SELECT rf_offline.fence($1,$2,$3,$4) AS state',[w,p,id,revision])).rows[0].state;
    if(recover){
      // Candidate observations, not leases. Each fence locks/rechecks the
      // revision and publishes in one transaction, as in the current worker.
      const {rows}=await pool.query('SELECT * FROM rf_offline.recovery_candidates($1,$2)',[w,p]);
      const changed=[];
      for(const {id,revision} of rows){
        const state=await fence(id,revision);
        if(state)changed.push({id,revision:revision+1,state});
      }
      console.log(JSON.stringify(changed));
    }else{
      const state=await fence(id,Number(rev));
      if(state)console.log(state);else process.exitCode=4;
    }
  }catch{console.error('Worker recovery unavailable');process.exitCode=1;}finally{await pool.end();}
}
