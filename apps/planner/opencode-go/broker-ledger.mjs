export function consumeAttempt(db, grantId, turnId, policy, charge, fail) {
  db.exec('BEGIN IMMEDIATE');
  // Add settlements without rewriting any historical reservation. An older
  // broker that ignores this table still counts the original worst case.
  db.exec(`CREATE TABLE IF NOT EXISTS attempts (
    grant_id TEXT NOT NULL, turn_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    charge INTEGER NOT NULL CHECK(charge>0), consumed_at TEXT NOT NULL,
    PRIMARY KEY(grant_id,turn_id)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS settlements (
    grant_id TEXT NOT NULL, turn_id TEXT NOT NULL, used INTEGER NOT NULL CHECK(used>0),
    PRIMARY KEY(grant_id,turn_id), FOREIGN KEY(grant_id,turn_id) REFERENCES attempts(grant_id,turn_id)
  ) STRICT, WITHOUT ROWID`);
  if (db.prepare('SELECT 1 FROM attempts WHERE grant_id=? AND turn_id=?').get(grantId, turnId)) fail('go_grant_consumed');
  const prior = db.prepare(`SELECT count(*) AS count, coalesce(sum(coalesce(s.used,a.charge)),0) AS charge,
    min(a.fingerprint) AS lo, max(a.fingerprint) AS hi FROM attempts a LEFT JOIN settlements s USING (grant_id,turn_id)
    WHERE a.grant_id=?`).get(grantId);
  if (prior.count && (prior.lo !== policy.fingerprint || prior.hi !== policy.fingerprint)) fail('go_grant_consumed');
  if (prior.count >= policy.maxRequests) fail('go_grant_consumed');
  if (prior.charge + charge > policy.totalUnits) fail('go_allowance');
  db.prepare('INSERT INTO attempts VALUES (?,?,?,?,?)').run(grantId, turnId, policy.fingerprint, charge, new Date().toISOString());
  db.exec('COMMIT');
}

export function settleAttempt(db, grantId, turnId, used, fail) {
  db.exec('BEGIN IMMEDIATE');
  const result = db.prepare(`INSERT INTO settlements (grant_id,turn_id,used)
    SELECT grant_id,turn_id,? FROM attempts WHERE grant_id=? AND turn_id=? AND charge>=?
    ON CONFLICT(grant_id,turn_id) DO NOTHING`).run(used, grantId, turnId, used);
  if (result.changes !== 1) fail('go_grant_consumed');
  db.exec('COMMIT');
}
