// Operator command, run on stdin inside the validated installation. Do not
// serialize full grants, keys, credentials, provider text or SQL exceptions.
const [action, bound, ...scope] = process.argv.slice(2);
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(x);
const rev = x => Number.isSafeInteger(x) && x > 0;
const scopeNames = ['workspaceId','projectId','actorId'];
const fields = [...scopeNames,'profileId','configRevision','profileRevision','modelId'];
const error = () => { throw new Error('invalid_binding'); };
let problem = 'Could not read a verified Go binding.';
try {
  const {readSelector, readPrivate, generationPaths} = await import('/app/apps/planner/opencode-go/broker-security.mjs');
  const {isGoModel} = await import('/app/apps/planner/opencode-go/models.mjs');
  const grantId = readSelector();
  function binding(g) {
    if (g?.grantId !== grantId || ![...scopeNames,'profileId'].every(k => id(g[k])) ||
        !rev(g.configRevision) || !rev(g.profileRevision) || !isGoModel('opencode-go',g.modelId)) error();
    return Object.fromEntries(['grantId',...fields].map(k=>[k,g[k]]));
  }
  if (action === 'grant' && bound === undefined) {
    // Never open the key file. The grant itself is read only in the broker.
    const [,path] = generationPaths(grantId);
    console.log(JSON.stringify(binding(JSON.parse(await readPrivate(path,8192)))));
  } else if (action === 'selection') {
    const issued = bound === 'null' ? null : binding(JSON.parse(bound));
    const ids = scope.length ? scope : issued && scopeNames.map(k=>issued[k]);
    if (!ids || ids.length!==3 || !ids.every(id)) {
      problem = 'Supply the intended workspace, project and human actor IDs (required before attachment).'; error();
    }
    const [workspaceId,projectId,actorId]=ids;
    const {default:pg} = await import('pg');
    const db = new pg.Client({host:'/run/rizzforge-pg',user:'rizzforge',database:'rizzforge',connectionTimeoutMillis:3000,
      options:'-c default_transaction_read_only=on -c statement_timeout=3000 -c search_path=pg_catalog'});
    await db.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await db.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",[workspaceId,projectId]);
      const { rows:[row] } = await db.query(`SELECT coalesce(s.mode,'demo') AS mode,coalesce(s.revision,1) AS config_rev,
        p.id,p.revision,p.provider_id,p.model_id FROM public.identity_actors a
        LEFT JOIN public.rf_pi_settings s ON s.w=a.workspace_id
        LEFT JOIN public.rf_pi_profile p ON p.w=s.w AND p.id=s.active_profile_id
        WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.id=$3 AND a.actor_type='human'
          AND a.role IN ('owner','director','contributor') AND a.revoked_at IS NULL`,ids);
      if (!row) { problem = 'No eligible human actor matched the specified workspace and project.'; error(); }
      const configRevision=Number(row.config_rev);
      if (!rev(configRevision) || !['go','test','disabled','demo'].includes(row.mode)) error();
      const current = row.mode !== 'go' ? null : binding({workspaceId,projectId,actorId,grantId,configRevision,
        profileId:row.id,profileRevision:Number(row.revision),modelId:row.model_id});
      if (current && row.provider_id!=='opencode-go') error();
      await db.query('COMMIT');
      if (readSelector()!==grantId) error();
      console.log(JSON.stringify({selectedGrantId:grantId,mode:row.mode,configRevision,issued,current,
        bindingMatches:issued ? !!current && fields.every(k=>issued[k]===current[k]) : null},null,2));
    } finally { await db.end(); }
  } else error();
} catch { console.error(problem); process.exitCode=1; }
