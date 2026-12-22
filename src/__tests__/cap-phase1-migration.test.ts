import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Static tests for migration 202612220001_cap_phase1_settings.sql and its
 * manual-only rollback. These read SQL and application source text only: they
 * do not connect to Supabase, execute SQL, or prove live database state.
 */

const projectRoot = process.cwd();
const migrationsDir = join(projectRoot, 'supabase', 'migrations');
const migrationPath = join(migrationsDir, '202612220001_cap_phase1_settings.sql');
const rollbackPath = join(projectRoot, 'supabase', 'rollbacks', '202612220001_cap_phase1_settings.rollback.sql');
const panelPath = join(projectRoot, 'src', 'components', 'admin', 'CapManagementPanel.tsx');
const studentPath = join(projectRoot, 'src', 'components', 'student', 'CapRegistrationExperience.tsx');

const migration = readFileSync(migrationPath, 'utf8');
const rollback = readFileSync(rollbackPath, 'utf8');
const panel = readFileSync(panelPath, 'utf8');
const student = readFileSync(studentPath, 'utf8');

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

const executableSql = stripSqlComments(migration);
const rollbackSql = stripSqlComments(rollback);
const migrationFiles = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'));

function functionBody(name: string): string {
  const pattern = new RegExp(
    `CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\$function\\$([\\s\\S]*?)\\$function\\$`,
    'i',
  );
  const match = executableSql.match(pattern);
  if (!match) throw new Error(`Function ${name} was not found in the migration.`);
  return match[1];
}

describe('migration 202612220001 — file shape and safety scope', () => {
  it('is a single transaction in supabase/migrations, with the rollback kept outside it', () => {
    expect(executableSql).toMatch(/^\s*BEGIN;/i);
    expect(executableSql).toMatch(/COMMIT;\s*$/i);
    expect(existsSync(migrationPath)).toBe(true);
    expect(existsSync(rollbackPath)).toBe(true);
    expect(migrationFiles.some((name) => name.includes('rollback'))).toBe(false);
    expect(migrationFiles.some((name) => name.startsWith('202612190003'))).toBe(false);
  });

  it('keeps both modules OFF by default and never enables CAP', () => {
    expect(executableSql).toMatch(
      /INSERT INTO public\.module_settings \(key, value\)\s+VALUES \('cap_option_form_enabled', 'false'::jsonb\)\s+ON CONFLICT \(key\) DO NOTHING;/i,
    );
    expect(executableSql).not.toMatch(/VALUES \('cap_option_form_enabled', 'true'/i);
    expect(executableSql).not.toMatch(/SET value = 'true'::jsonb/i);
    expect(executableSql).not.toMatch(/UPDATE public\.cap_settings[\s\S]*?is_active = true[\s\S]*?;/i);
  });

  it('does not alter, grant on, or add policies to exam, profile or other unrelated tables', () => {
    const unrelated = 'profiles|applications|exams|exam_days|exam_questions|exam_attempts|exam_answers|documents|colleges|courses|seat_intake';
    expect(executableSql).not.toMatch(new RegExp(`(?:ALTER TABLE|GRANT [^;]*ON TABLE|REVOKE [^;]*ON TABLE) public\\.(?:${unrelated})\\b`, 'i'));
    expect(executableSql).not.toMatch(new RegExp(`CREATE POLICY[^;]*ON public\\.(?:${unrelated})\\b`, 'i'));
    expect(executableSql).not.toMatch(new RegExp(`CREATE TRIGGER[^;]*ON public\\.(?:${unrelated})\\b`, 'i'));
  });
});

describe('migration 202612220001 — settings, deadlines and emergency close schema', () => {
  it('adds the Option Form switch to the student-readable module_settings allowlist and keeps admins read-all', () => {
    const policy = executableSql.match(/CREATE POLICY "Authenticated users can read published module flags"[\s\S]*?;/i)?.[0] ?? '';
    expect(policy).toContain("'cap_registration_enabled'");
    expect(policy).toContain("'cap_option_form_enabled'");
    expect(policy).toContain("'documents_enabled'");
    expect(policy).toContain("'score_card_published'");
    expect(executableSql).not.toMatch(/DROP POLICY[^;]*"Admins can read module settings"/i);
  });

  it('adds the final submission deadline and per-module emergency closure columns', () => {
    for (const column of [
      'final_submission_deadline',
      'registration_emergency_closed_at',
      'registration_emergency_close_reason',
      'option_form_emergency_closed_at',
      'option_form_emergency_close_reason',
    ]) {
      expect(executableSql).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS ${column}\\b`, 'i'));
    }
  });

  it('requires an emergency close timestamp and a 3–500 character reason together', () => {
    const registrationCheck = executableSql.match(/ADD CONSTRAINT cap_settings_registration_emergency_check[\s\S]*?;/i)?.[0] ?? '';
    const optionCheck = executableSql.match(/ADD CONSTRAINT cap_settings_option_form_emergency_check[\s\S]*?;/i)?.[0] ?? '';
    for (const check of [registrationCheck, optionCheck]) {
      expect(check).toMatch(/IS NULL AND[\s\S]*IS NULL/i);
      expect(check).toMatch(/char_length\(btrim\(/i);
      expect(check).toMatch(/BETWEEN 3 AND 500/i);
    }
    expect(registrationCheck).toContain('registration_emergency_closed_at IS NOT NULL');
    expect(optionCheck).toContain('option_form_emergency_closed_at IS NOT NULL');
  });

  it('grants only the deadline column for admin cycle edits and no direct UPDATE on emergency columns', () => {
    expect(executableSql).toMatch(/GRANT INSERT \(final_submission_deadline\) ON TABLE public\.cap_settings TO authenticated;/i);
    expect(executableSql).toMatch(/GRANT UPDATE \(final_submission_deadline\) ON TABLE public\.cap_settings TO authenticated;/i);
    expect(executableSql).not.toMatch(/GRANT[^;]*emergency[^;]*ON TABLE public\.cap_settings/i);
    expect(executableSql).not.toMatch(/GRANT[^;]*\bALL\b[^;]*ON TABLE public\.(cap_settings|module_settings|cap_audit_log)/i);
  });
});

describe('migration 202612220001 — cap_settings.updated_at fix', () => {
  it('uses a BEFORE UPDATE trigger instead of granting UPDATE (updated_at)', () => {
    expect(functionBody('set_cap_settings_updated_at')).toMatch(/NEW\.updated_at := now\(\);/i);
    expect(executableSql).toMatch(/CREATE TRIGGER set_cap_settings_updated_at_trigger\s+BEFORE UPDATE ON public\.cap_settings\s+FOR EACH ROW EXECUTE FUNCTION public\.set_cap_settings_updated_at\(\);/i);
    expect(executableSql).not.toMatch(/GRANT[^;]*updated_at[^;]*ON TABLE public\.cap_settings/i);
    expect(executableSql).toMatch(/REVOKE EXECUTE ON FUNCTION public\.set_cap_settings_updated_at\(\) FROM PUBLIC, anon;/i);
  });

  it('stops the admin panel from sending updated_at when updating a cycle', () => {
    expect(panel).not.toMatch(/supabase\.from\('cap_settings'\)\.(?:update|insert|upsert)\(/);
    expect(panel).not.toContain('...payload, updated_at');
    expect(panel).toContain("rpc('admin_save_cap_cycle'");
    expect(panel).toContain("rpc('admin_set_cap_module_enabled'");
  });
});

describe('migration 202612220001 — audit history', () => {
  it('records the new cap_settings fields and emergency reasons in the audit trigger', () => {
    const body = functionBody('write_cap_audit_log');
    for (const field of [
      'final_submission_deadline',
      'registration_emergency_closed_at',
      'registration_emergency_close_reason',
      'option_form_emergency_closed_at',
      'option_form_emergency_close_reason',
    ]) {
      expect(body).toContain(field);
    }
    expect(executableSql).toMatch(/CREATE OR REPLACE FUNCTION public\.write_cap_audit_log\(\)[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path TO ''/i);
    expect(body).toMatch(/TG_TABLE_NAME = 'module_settings'/);
    expect(body).toMatch(/md5\(OLD\.key\)::uuid/);
    expect(body).toMatch(/md5\(NEW\.key\)::uuid/);
  });

  it('attaches the audit trigger to module_settings so ON/OFF changes are recorded', () => {
    expect(executableSql).toMatch(
      /CREATE TRIGGER cap_audit_log_trigger\s+AFTER INSERT OR UPDATE OR DELETE ON public\.module_settings\s+FOR EACH ROW EXECUTE FUNCTION public\.write_cap_audit_log\(\);/i,
    );
  });

  it('records emergency closure via the cap_settings audit trigger (existing attachment kept)', () => {
    expect(executableSql).not.toMatch(/DROP TRIGGER[^;]*cap_audit_log_trigger ON public\.cap_settings/i);
    expect(functionBody('admin_emergency_close_cap_module')).toMatch(/UPDATE public\.cap_settings/i);
  });
});

describe('migration 202612220001 — student RPC gates and permanent Option Form lock', () => {
  it('submit_cap_registration respects the module switch, emergency closure and final deadline', () => {
    const body = functionBody('submit_cap_registration');
    expect(body).toContain("ms.key = 'cap_registration_enabled'");
    expect(body).toMatch(/registration_emergency_closed_at IS NOT NULL/i);
    expect(body).toMatch(/final_submission_deadline IS NOT NULL AND v_cycle\.final_submission_deadline < v_now/i);
    expect(body).toMatch(/registration_opens_at IS NOT NULL AND v_cycle\.registration_opens_at > v_now/i);
    expect(body).toMatch(/registration_closes_at IS NOT NULL AND v_cycle\.registration_closes_at < v_now/i);
  });

  it('save_cap_options uses the independent Option Form switch and the deadline/emergency gates', () => {
    const body = functionBody('save_cap_options');
    expect(body).toContain("ms.key = 'cap_option_form_enabled'");
    expect(body).not.toContain("ms.key = 'cap_registration_enabled'");
    expect(body).toMatch(/option_form_emergency_closed_at IS NOT NULL/i);
    expect(body).toMatch(/final_submission_deadline IS NOT NULL AND v_cycle\.final_submission_deadline < v_now/i);
    expect(body).toMatch(/option_form_opens_at IS NOT NULL AND v_cycle\.option_form_opens_at > v_now/i);
    expect(body).toMatch(/option_form_closes_at IS NOT NULL AND v_cycle\.option_form_closes_at < v_now/i);
  });

  it('keeps the existing permanent Option Form lock: only submitted registrations may edit options', () => {
    const body = functionBody('save_cap_options');
    expect(body).toMatch(/IF v_registration\.status <> 'submitted' THEN RAISE EXCEPTION 'Only submitted registrations can edit options'; END IF;/i);
    expect(body.indexOf("v_registration.status <> 'submitted'")).toBeLessThan(body.indexOf("ms.key = 'cap_option_form_enabled'"));
    expect(student).toContain("data?.registration?.status === 'submitted'");
    expect(student).not.toMatch(/canEditOptions[^\n]*status === 'locked'|status === 'locked'[^\n]*canEditOptions/);
  });
});

describe('migration 202612220001 — admin RPCs and grants', () => {
  it('adds the module-toggle, emergency-close and lift RPCs with server-side admin checks', () => {
    expect(functionBody('admin_set_cap_module_enabled')).toMatch(/profile.*role IN \('admin', 'super_admin'\)/i);
    expect(functionBody('admin_set_cap_module_enabled')).toContain("p_key NOT IN ('cap_registration_enabled', 'cap_option_form_enabled')");

    const emergency = functionBody('admin_emergency_close_cap_module');
    expect(emergency).toMatch(/profile.*role IN \('admin', 'super_admin'\)/i);
    expect(emergency).toContain("p_module NOT IN ('registration', 'option_form')");
    expect(emergency).toMatch(/char_length\(v_reason\) < 3 OR char_length\(v_reason\) > 500/);

    const lift = functionBody('admin_lift_cap_emergency_close');
    expect(lift).toMatch(/profile.*role IN \('admin', 'super_admin'\)/i);
    expect(lift).toContain('registration_emergency_closed_at IS NOT NULL');
    expect(lift).toContain('option_form_emergency_closed_at IS NOT NULL');
  });

  it('revokes PUBLIC/anon EXECUTE and grants only authenticated on the three new RPCs', () => {
    for (const signature of [
      'admin_set_cap_module_enabled\\(text, boolean\\)',
      'admin_emergency_close_cap_module\\(uuid, text, text\\)',
      'admin_lift_cap_emergency_close\\(uuid, text\\)',
    ]) {
      expect(executableSql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${signature} FROM PUBLIC, anon, authenticated;`, 'i'));
      expect(executableSql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${signature} TO authenticated;`, 'i'));
      expect(executableSql).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${signature} TO [^;]*(?:PUBLIC|anon)`, 'i'));
    }
  });
});

describe('migration 202612220001 — rollback plan', () => {
  it('is a manual-only file with a safety guard and baseline queries', () => {
    expect(rollback).toMatch(/MANUAL-ONLY/i);
    expect(rollback).toMatch(/RAISE EXCEPTION/i);
    expect(rollback).toMatch(/Do NOT move this file into supabase\/migrations/i);
    expect(rollback).toContain('information_schema');
    expect(rollback).toContain('pg_policies');
    expect(rollback).toContain('pg_get_functiondef');
    expect(rollback).toContain('aclexplode');
  });

  it('reverses the added objects and policies without enabling CAP', () => {
    expect(rollbackSql).toMatch(/DROP TRIGGER IF EXISTS cap_audit_log_trigger ON public\.module_settings;/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_set_cap_module_enabled\(text, boolean\);/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_emergency_close_cap_module\(uuid, text, text\);/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_lift_cap_emergency_close\(uuid, text\);/i);
    expect(rollbackSql).toMatch(/DROP TRIGGER IF EXISTS set_cap_settings_updated_at_trigger ON public\.cap_settings;/i);
    expect(rollbackSql).toMatch(/DROP FUNCTION IF EXISTS public\.set_cap_settings_updated_at\(\);/i);
    expect(rollbackSql).toMatch(/DELETE FROM public\.module_settings WHERE key = 'cap_option_form_enabled';/i);
    expect(rollbackSql).toMatch(/DROP COLUMN IF EXISTS final_submission_deadline/i);
    expect(rollbackSql).not.toMatch(/SET value = 'true'/i);
  });

  it('restores the pre-Phase-1 module_settings allowlist without the Option Form switch', () => {
    const restoredPolicy = rollbackSql.match(/CREATE POLICY "Authenticated users can read published module flags"[\s\S]*?;/i)?.[0] ?? '';
    expect(restoredPolicy).toContain("'cap_registration_enabled'");
    expect(restoredPolicy).not.toContain("'cap_option_form_enabled'");
  });

  it('restores the pre-Phase-1 RPC bodies including the original status lock guard', () => {
    const rollbackSave = rollbackSql.match(/CREATE OR REPLACE FUNCTION public\.save_cap_options[\s\S]*?\$function\$([\s\S]*?)\$function\$/i)?.[1] ?? '';
    expect(rollbackSave).toContain("IF v_registration.status <> 'submitted' THEN RAISE EXCEPTION 'Only submitted registrations can edit options'; END IF;");
    expect(rollbackSave).toContain("ms.key = 'cap_registration_enabled'");
    expect(rollbackSave).not.toContain("ms.key = 'cap_option_form_enabled'");
    const rollbackSubmit = rollbackSql.match(/CREATE OR REPLACE FUNCTION public\.submit_cap_registration[\s\S]*?\$function\$([\s\S]*?)\$function\$/i)?.[1] ?? '';
    expect(rollbackSubmit).not.toContain('registration_emergency_closed_at');
    expect(rollbackSubmit).not.toContain('final_submission_deadline');
  });
});

describe('application wiring for the independent Option Form switch', () => {
  it('student page loads and gates on cap_option_form_enabled separately from cap_registration_enabled', () => {
    expect(student).toContain("['cap_registration_enabled', 'cap_option_form_enabled']");
    expect(student).toMatch(/const optionsOpen = Boolean\(data\?\.optionFormEnabled/);
    expect(student).toMatch(/const registrationOpen = Boolean\(data\?\.enabled/);
    expect(student).toContain('option_form_emergency_closed_at');
    expect(student).toContain('final_submission_deadline');
  });

  it('admin panel loads both switches, the deadline and emergency columns', () => {
    expect(panel).toContain("['cap_registration_enabled', 'cap_option_form_enabled']");
    expect(panel).toContain('final_submission_deadline,registration_emergency_closed_at');
    expect(panel).toContain('final_submission_deadline: finalDeadline');
    expect(panel).toContain("rpc('admin_emergency_close_cap_module'");
    expect(panel).toContain("rpc('admin_lift_cap_emergency_close'");
  });
});
