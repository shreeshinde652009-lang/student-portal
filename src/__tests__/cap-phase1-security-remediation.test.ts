import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Static tests for migration 202612220002_cap_phase1_security_remediation.sql,
 * its manual-only rollback, the updated 202612220001 rollback, and release
 * notes. These read SQL/source text only: they do not connect to Supabase,
 * execute SQL, apply migrations, or prove live database state.
 */

const projectRoot = process.cwd();
const migrationsDir = join(projectRoot, 'supabase', 'migrations');
const migrationPath = join(migrationsDir, '202612220002_cap_phase1_security_remediation.sql');
const rollbackPath = join(projectRoot, 'supabase', 'rollbacks', '202612220002_cap_phase1_security_remediation.rollback.sql');
const phase1RollbackPath = join(projectRoot, 'supabase', 'rollbacks', '202612220001_cap_phase1_settings.rollback.sql');
const phase1MigrationPath = join(migrationsDir, '202612220001_cap_phase1_settings.sql');
const releaseNote1Path = join(projectRoot, 'supabase', 'release-notes', '202612220001_cap_phase1_settings.md');
const releaseNote2Path = join(projectRoot, 'supabase', 'release-notes', '202612220002_cap_phase1_security_remediation.md');
const panelPath = join(projectRoot, 'src', 'components', 'admin', 'CapManagementPanel.tsx');

const migration = readFileSync(migrationPath, 'utf8');
const rollback = readFileSync(rollbackPath, 'utf8');
const phase1Rollback = readFileSync(phase1RollbackPath, 'utf8');
const phase1Migration = readFileSync(phase1MigrationPath, 'utf8');
const releaseNote1 = readFileSync(releaseNote1Path, 'utf8');
const releaseNote2 = readFileSync(releaseNote2Path, 'utf8');
const panel = readFileSync(panelPath, 'utf8');

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

const executableSql = stripSqlComments(migration);
const rollbackSql = stripSqlComments(rollback);
const phase1RollbackSql = stripSqlComments(phase1Rollback);
const phase1ExecutableSql = stripSqlComments(phase1Migration);
const migrationFiles = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'));

function functionBody(name: string, sql: string = executableSql): string {
  const pattern = new RegExp(
    `CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\$function\\$([\\s\\S]*?)\\$function\\$`,
    'i',
  );
  const match = sql.match(pattern);
  if (!match) throw new Error(`Function ${name} was not found.`);
  return match[1];
}

describe('202612220002 — file shape and safety scope', () => {
  it('is a single transaction in supabase/migrations and keeps its rollback outside', () => {
    expect(executableSql).toMatch(/^\s*BEGIN;/i);
    expect(executableSql).toMatch(/COMMIT;\s*$/i);
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);
    expect(migrationFiles.some((name) => name.includes('rollback'))).toBe(false);
    expect(migrationFiles.filter((name) => name.startsWith('202612220002')).length).toBe(1);
  });

  it('sets a lock timeout and never enables CAP or writes module_settings rows', () => {
    expect(executableSql).toMatch(/SET LOCAL lock_timeout = '5s';/i);
    expect(executableSql).not.toMatch(/INSERT INTO public\.module_settings/i);
    expect(executableSql).not.toMatch(/UPDATE public\.module_settings/i);
    expect(executableSql).not.toMatch(/DELETE FROM public\.module_settings/i);
    expect(executableSql).not.toMatch(/SET value\s*=\s*'true'::jsonb/i);
    expect(executableSql).not.toMatch(/SET\s+is_active\s*=\s*true/i);
    expect(executableSql).toMatch(/final_submission_deadline,\s*is_active\s*\)\s*VALUES\s*\([\s\S]*?,\s*false\s*\)/i);
  });

  it('does not alter, grant on, or add policies/triggers to unrelated tables', () => {
    const unrelated = 'profiles|applications|exams|exam_days|exam_questions|exam_attempts|exam_answers|documents|colleges|courses|seat_intake';
    expect(executableSql).not.toMatch(new RegExp(`(?:ALTER TABLE|GRANT [^;]*ON TABLE|REVOKE [^;]*ON TABLE) public\\.(?:${unrelated})\\b`, 'i'));
    expect(executableSql).not.toMatch(new RegExp(`CREATE POLICY[^;]*ON public\\.(?:${unrelated})\\b`, 'i'));
    expect(executableSql).not.toMatch(new RegExp(`CREATE TRIGGER[^;]*ON public\\.(?:${unrelated})\\b`, 'i'));
  });

  it('preserves the student registration and Option Form RPCs and permanent lock code', () => {
    expect(executableSql).not.toMatch(/FUNCTION public\.submit_cap_registration/i);
    expect(executableSql).not.toMatch(/FUNCTION public\.save_cap_options/i);
    expect(executableSql).not.toMatch(/v_registration\.status <> 'submitted'/i);
  });
});

describe('202612220002 — H-1 cap_settings writes', () => {
  it('revokes all direct write privileges and column grants from client roles', () => {
    expect(executableSql).toMatch(/REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER\s+ON TABLE public\.cap_settings FROM PUBLIC, anon, authenticated;/i);
    expect(executableSql).toMatch(/REVOKE INSERT \([^)]*final_submission_deadline[^)]*\)\s+ON TABLE public\.cap_settings FROM PUBLIC, anon, authenticated;/i);
    expect(executableSql).toMatch(/REVOKE UPDATE \([^)]*final_submission_deadline[^)]*\)\s+ON TABLE public\.cap_settings FROM PUBLIC, anon, authenticated;/i);
    expect(executableSql).not.toMatch(/GRANT[^;]*ON TABLE public\.cap_settings/i);
  });

  it('adds admin_save_cap_cycle with server-side admin verification and SECURITY DEFINER hardening', () => {
    expect(executableSql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_save_cap_cycle\([\s\S]*?\)\s+RETURNS uuid[\s\S]*?SECURITY DEFINER\s+SET search_path TO ''/i);
    const body = functionBody('admin_save_cap_cycle');
    expect(body).toMatch(/profiles p[\s\S]*?role IN \('admin', 'super_admin'\)/i);
    expect(body).toMatch(/IF char_length\(v_name\) < 1 OR char_length\(v_name\) > 100 THEN\s+RAISE EXCEPTION/i);
    expect(body).toMatch(/p_registration_opens_at > p_registration_closes_at/i);
    expect(body).toMatch(/p_option_form_opens_at > p_option_form_closes_at/i);
    expect(body).toMatch(/p_final_submission_deadline < p_registration_opens_at/i);
    expect(body).toMatch(/p_final_submission_deadline < p_option_form_opens_at/i);
    expect(body).toMatch(/VALUES \([\s\S]*?false\s*\)\s*RETURNING id INTO v_id/i);
    expect(body).toMatch(/UPDATE public\.cap_settings[\s\S]*?WHERE id = p_id[\s\S]*?IF v_id IS NULL THEN\s+RAISE EXCEPTION 'CAP cycle not found'/i);
  });

  it('grants EXECUTE on admin_save_cap_cycle only to authenticated', () => {
    expect(executableSql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_save_cap_cycle\([^)]*\)\s+FROM PUBLIC, anon, authenticated;/i);
    expect(executableSql).toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_save_cap_cycle\([^)]*\)\s+TO authenticated;/i);
    expect(executableSql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_save_cap_cycle\([^)]*\)\s+TO[^;]*(?:PUBLIC|anon)/i);
  });

  it('routes the admin panel cycle create/update through the RPC without direct table writes', () => {
    expect(panel).toContain("rpc('admin_save_cap_cycle'");
    expect(panel).toMatch(/p_id: cycleDraft\.id \|\| null/);
    expect(panel).toContain('p_final_submission_deadline: payload.final_submission_deadline');
    expect(panel).not.toMatch(/\.from\('cap_settings'\)\s*\.(?:update|insert|upsert)\(/);
  });
});

describe('202612220002 — H-2 module_settings writes', () => {
  it('revokes direct table and column writes while keeping reads untouched', () => {
    expect(executableSql).toMatch(/REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER\s+ON TABLE public\.module_settings FROM PUBLIC, anon, authenticated;/i);
    expect(executableSql).toMatch(/REVOKE UPDATE \(value, updated_at\)\s+ON TABLE public\.module_settings FROM PUBLIC, anon, authenticated;/i);
    expect(executableSql).not.toMatch(/GRANT[^;]*ON TABLE public\.module_settings/i);
    expect(executableSql).not.toMatch(/CREATE POLICY[^;]*ON public\.module_settings/i);
  });

  it('keeps the admin-verified module switch RPC as the only write path', () => {
    expect(phase1ExecutableSql).toMatch(/CREATE OR REPLACE FUNCTION public\.admin_set_cap_module_enabled\(p_key text, p_enabled boolean\)[\s\S]*?SECURITY DEFINER[\s\S]*?role IN \('admin', 'super_admin'\)/i);
    expect(panel).toContain("rpc('admin_set_cap_module_enabled'");
    expect(panel).not.toMatch(/\.from\('module_settings'\)\s*\.(?:update|insert|upsert)\(/);
  });
});

describe('202612220001 rollback — M-1 and M-2', () => {
  it('requires a captured baseline and deletes cap_option_form_enabled only when absent from it', () => {
    expect(phase1RollbackSql).toMatch(/CREATE TEMP TABLE cap_phase1_baseline/i);
    expect(phase1RollbackSql).toMatch(/RAISE EXCEPTION 'ABORT: populate cap_phase1_baseline/i);
    expect(phase1RollbackSql).toMatch(/IF v_baseline\.existed IS FALSE THEN[\s\S]*?DELETE FROM public\.module_settings WHERE key = 'cap_option_form_enabled';/i);
    expect(phase1RollbackSql).toMatch(/ELSIF v_baseline\.existed IS TRUE THEN[\s\S]*?SET value = v_baseline\.value/i);
    const baselineGuardIndex = phase1RollbackSql.indexOf("WHERE key = 'cap_option_form_enabled'");
    const deleteIndex = phase1RollbackSql.indexOf("DELETE FROM public.module_settings WHERE key = 'cap_option_form_enabled';");
    expect(baselineGuardIndex).toBeGreaterThan(-1);
    expect(deleteIndex).toBeGreaterThan(baselineGuardIndex);
  });

  it('archives populated Phase 1 cap_settings rows and aborts before dropping columns if archiving fails', () => {
    expect(phase1RollbackSql).toMatch(/CREATE TABLE IF NOT EXISTS public\.cap_phase1_rollback_archive/i);
    expect(phase1RollbackSql).toMatch(/INSERT INTO public\.cap_phase1_rollback_archive \(kind, record_key, payload\)\s+SELECT 'cap_settings', cs\.id::text, to_jsonb\(cs\)/i);
    expect(phase1RollbackSql).toMatch(/IF v_missing > 0 THEN\s+RAISE EXCEPTION 'ABORT: % CAP cycle row\(s\) with Phase 1 data could not be safely archived/i);
    const archiveIndex = phase1RollbackSql.indexOf("SELECT 'cap_settings', cs.id::text, to_jsonb(cs)");
    const dropIndex = phase1RollbackSql.indexOf('DROP COLUMN IF EXISTS final_submission_deadline');
    expect(archiveIndex).toBeGreaterThan(-1);
    expect(dropIndex).toBeGreaterThan(archiveIndex);
    expect(phase1RollbackSql).toMatch(/REVOKE ALL PRIVILEGES ON TABLE public\.cap_phase1_rollback_archive\s+FROM PUBLIC, anon, authenticated;/i);
  });

  it('tells operators to roll back the remediation migration first', () => {
    expect(phase1Rollback).toContain('202612220002_cap_phase1_security_remediation.rollback.sql');
    expect(phase1Rollback).toMatch(/stop-on-error/i);
  });
});

describe('202612220002 — M-3 default-off release note', () => {
  it('documents that cap_option_form_enabled defaults to false and is explicitly enabled', () => {
    expect(releaseNote1).toMatch(/cap_option_form_enabled/);
    expect(releaseNote1).toMatch(/defaults to OFF|defaults to false|`false`/i);
    expect(releaseNote1).toMatch(/ON CONFLICT \(key\) DO NOTHING/);
    expect(releaseNote1).toMatch(/existing students lose Option Form editing/i);
    expect(releaseNote1).toMatch(/explicit admin action|explicitly enables/i);
    expect(phase1ExecutableSql).toMatch(
      /INSERT INTO public\.module_settings \(key, value\)\s+VALUES \('cap_option_form_enabled', 'false'::jsonb\)\s+ON CONFLICT \(key\) DO NOTHING;/i,
    );
    expect(migration).toMatch(/M-3 RELEASE NOTE/i);
  });
});

describe('202612220002 — M-4 audit attribution and immutability', () => {
  it('adds immutable actor snapshot columns and drops the auth.users FK that nulled actor_id', () => {
    expect(executableSql).toMatch(/ALTER TABLE public\.cap_audit_log\s+ADD COLUMN IF NOT EXISTS actor_email text,\s+ADD COLUMN IF NOT EXISTS actor_role text;/i);
    expect(executableSql).toMatch(/confrelid = 'auth\.users'::regclass/i);
    expect(executableSql).toMatch(/ALTER TABLE public\.cap_audit_log DROP CONSTRAINT/i);
  });

  it('records actor_email, actor_role, and module_settings updated_by/updated_at in the audit trigger', () => {
    const body = functionBody('write_cap_audit_log');
    expect(body).toContain('v_actor_email');
    expect(body).toContain('v_actor_role');
    expect(body).toMatch(/FROM auth\.users u/);
    expect(body).toMatch(/INSERT INTO public\.cap_audit_log \(actor_id, actor_email, actor_role,/i);
    expect(body).toMatch(/'updated_at', NEW\.updated_at, 'updated_by', NEW\.updated_by/i);
    expect(body).toMatch(/'updated_at', OLD\.updated_at, 'updated_by', OLD\.updated_by/i);
  });

  it('adds append-only triggers that reject UPDATE, DELETE and TRUNCATE', () => {
    const body = functionBody('prevent_cap_audit_log_mutation');
    expect(body).toMatch(/RAISE EXCEPTION 'CAP audit log entries are append-only/i);
    expect(executableSql).toMatch(/REVOKE EXECUTE ON FUNCTION public\.prevent_cap_audit_log_mutation\(\) FROM PUBLIC, anon;/i);
    expect(executableSql).toMatch(/CREATE TRIGGER prevent_cap_audit_log_mutation_row_trigger\s+BEFORE UPDATE OR DELETE ON public\.cap_audit_log\s+FOR EACH ROW EXECUTE FUNCTION public\.prevent_cap_audit_log_mutation\(\);/i);
    expect(executableSql).toMatch(/CREATE TRIGGER prevent_cap_audit_log_mutation_truncate_trigger\s+BEFORE TRUNCATE ON public\.cap_audit_log\s+FOR EACH STATEMENT EXECUTE FUNCTION public\.prevent_cap_audit_log_mutation\(\);/i);
  });

  it('documents audit immutability limitations', () => {
    expect(releaseNote2).toMatch(/superuser|owners/i);
    expect(releaseNote2).toMatch(/session_replication_role = replica/i);
    expect(releaseNote2).toMatch(/WORM/i);
    expect(releaseNote2).toMatch(/historical rows/i);
    expect(releaseNote2).toContain('actor_email');
    expect(releaseNote2).toContain('actor_role');
  });
});

describe('202612220002 — LOW findings', () => {
  it('L-1 rejects a repeated emergency close instead of overwriting the reason', () => {
    const body = functionBody('admin_emergency_close_cap_module');
    expect(body).toContain('CAP registration is already emergency-closed');
    expect(body).toContain('The Option Form is already emergency-closed');
    expect(body).not.toMatch(/coalesce\(registration_emergency_closed_at, now\(\)\)/i);
    expect(body).not.toMatch(/coalesce\(option_form_emergency_closed_at, now\(\)\)/i);
  });

  it('L-2 scopes emergency close and lift to the active cycle', () => {
    const closeBody = functionBody('admin_emergency_close_cap_module');
    const liftBody = functionBody('admin_lift_cap_emergency_close');
    for (const body of [closeBody, liftBody]) {
      expect(body).toMatch(/WHERE cs\.id = p_cap_setting_id AND cs\.is_active = true/i);
      expect(body).toContain("RAISE EXCEPTION 'Active CAP cycle not found'");
    }
  });

  it('L-3 validates windows and deadline server-side in admin_save_cap_cycle', () => {
    const body = functionBody('admin_save_cap_cycle');
    expect(body).toMatch(/Registration opening time must be before its closing time/i);
    expect(body).toMatch(/Option form opening time must be before its closing time/i);
    expect(body).toMatch(/The final submission deadline cannot be before registration or option entry opens/i);
  });

  it('L-6 sets a local lock timeout for the migration transaction', () => {
    expect(executableSql).toMatch(/BEGIN;\s*SET LOCAL lock_timeout = '5s';/i);
  });
});

describe('202612220002 — remediation rollback', () => {
  it('is manual-only with a guard and baseline capture', () => {
    expect(rollback).toMatch(/MANUAL-ONLY/i);
    expect(rollback).toMatch(/RAISE EXCEPTION/i);
    expect(rollback).toContain('Do NOT move this file into supabase/migrations');
    expect(rollback).toContain('pg_get_functiondef');
    expect(rollbackSql).toMatch(/^\s*BEGIN;/i);
    expect(rollbackSql).toMatch(/COMMIT;\s*$/i);
  });

  it('removes remediation objects and restores Phase 1 RPC bodies and grants', () => {
    expect(rollbackSql).toMatch(/DROP TRIGGER IF EXISTS prevent_cap_audit_log_mutation_row_trigger ON public\.cap_audit_log;/i);
    expect(rollbackSql).toMatch(/DROP TRIGGER IF EXISTS prevent_cap_audit_log_mutation_truncate_trigger ON public\.cap_audit_log;/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.prevent_cap_audit_log_mutation\(\);/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_save_cap_cycle\(uuid, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz\);/i);
    expect(rollbackSql).toMatch(/GRANT UPDATE \(value, updated_at\) ON TABLE public\.module_settings TO authenticated;/i);
    expect(rollbackSql).toMatch(/GRANT UPDATE \([^)]*final_submission_deadline[^)]*\)\s+ON TABLE public\.cap_settings TO authenticated;/i);

    const emergencyBody = functionBody('admin_emergency_close_cap_module', rollbackSql);
    expect(emergencyBody).toMatch(/coalesce\(registration_emergency_closed_at, now\(\)\)/i);
    expect(emergencyBody).not.toMatch(/is_active = true/i);
    const auditBody = functionBody('write_cap_audit_log', rollbackSql);
    expect(auditBody).toMatch(/INSERT INTO public\.cap_audit_log \(actor_id, table_name/i);
  });

  it('does not delete audit data, drop actor snapshot columns, or enable CAP', () => {
    expect(rollbackSql).not.toMatch(/DROP COLUMN[^;]*actor_email/i);
    expect(rollbackSql).not.toMatch(/DROP COLUMN[^;]*actor_role/i);
    expect(rollbackSql).not.toMatch(/DELETE FROM public\.cap_audit_log/i);
    expect(rollbackSql).not.toMatch(/SET value\s*=\s*'true'/i);
    expect(rollbackSql).not.toMatch(/INSERT INTO public\.module_settings/i);
  });
});
