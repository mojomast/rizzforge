import { transaction } from '../store.mjs';

export async function initPiSettings(migrations) {
  await transaction(migrations, async c => {
    await c.query('SELECT pg_advisory_xact_lock(78343271)');
    await c.query(`CREATE TABLE IF NOT EXISTS rf_pi_settings (
        w text PRIMARY KEY,
        revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
        mode text NOT NULL DEFAULT 'demo',
        active_profile_id text,
        last_check_at timestamptz
      );
      CREATE TABLE IF NOT EXISTS rf_pi_profile (
        w text NOT NULL REFERENCES rf_pi_settings(w),
        id text NOT NULL,
        revision bigint NOT NULL CHECK (revision > 0),
        provider_id text NOT NULL,
        model_id text NOT NULL,
        credential_version bigint NOT NULL CHECK (credential_version >= 0),
        expects_credential boolean NOT NULL,
        checked boolean NOT NULL DEFAULT false,
        PRIMARY KEY (w,id),
        CHECK (NOT expects_credential OR credential_version > 0)
      );
      CREATE TABLE IF NOT EXISTS rf_pi_secret (
        w text NOT NULL,
        profile_id text NOT NULL,
        credential_version bigint NOT NULL CHECK (credential_version > 0),
        sealed bytea NOT NULL CHECK (octet_length(sealed) > 28),
        PRIMARY KEY (w,profile_id),
        FOREIGN KEY (w,profile_id) REFERENCES rf_pi_profile(w,id) ON DELETE CASCADE
      )`);
    // Replace the two original implicit CHECK names without rewriting the data
    // or changing the active selection. The advisory lock serializes upgrades.
    for (const [table, name, expr] of [
      ['rf_pi_settings', 'pi_settings_mode_v2', "mode IN ('demo','test','go','disabled')"],
      ['rf_pi_settings', 'pi_settings_binding_v2', "(mode IN ('test','go')) = (active_profile_id IS NOT NULL)"],
      ['rf_pi_profile', 'pi_go_no_local_credential', "provider_id <> 'opencode-go' OR (NOT expects_credential AND credential_version = 0)"],
    ]) {
      const { rowCount } = await c.query('SELECT 1 FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2', [table, name]);
      if (!rowCount) await c.query(`ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${expr})`);
    }
    const { rowCount: oldChecks } = await c.query(`SELECT 1 FROM pg_constraint WHERE conrelid='rf_pi_settings'::regclass
      AND conname IN ('rf_pi_settings_mode_check','rf_pi_settings_check')`);
    if (oldChecks) await c.query(`ALTER TABLE rf_pi_settings DROP CONSTRAINT IF EXISTS rf_pi_settings_mode_check,
      DROP CONSTRAINT IF EXISTS rf_pi_settings_check`);
    for (const table of ['rf_pi_settings', 'rf_pi_profile', 'rf_pi_secret']) {
      await c.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
        REVOKE ALL ON ${table} FROM PUBLIC`);
      const { rowCount } = await c.query(`SELECT 1 FROM pg_policies
        WHERE schemaname=current_schema() AND tablename=$1 AND policyname='pi_workspace_scope'`, [table]);
      if (!rowCount) await c.query(`CREATE POLICY pi_workspace_scope ON ${table}
        USING (w = current_setting('rf.workspace',true))
        WITH CHECK (w = current_setting('rf.workspace',true))`);
    }
    if (process.env.MIGRATION_DATABASE_URL) await c.query(`
      GRANT SELECT,INSERT,UPDATE ON rf_pi_settings,rf_pi_profile TO rizzforge;
      GRANT SELECT,INSERT,UPDATE,DELETE ON rf_pi_secret TO rizzforge`);
  });
}
