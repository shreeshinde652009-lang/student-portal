import { useState } from 'react';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SystemSettingsPanel, type ModuleSettings } from '@/components/admin/SystemSettingsPanel';

const { createClientMock } = vi.hoisted(() => ({ createClientMock: vi.fn() }));
vi.mock('@/lib/supabase', () => ({ createClient: createClientMock }));

/**
 * BLK-1 / MED-1..4 remediation tests. The SQL and documentation assertions read
 * repository text only: they do not connect to Supabase, execute SQL, apply
 * migrations, or run the read-only verification script.
 */

const projectRoot = process.cwd();
const migrationsDir = join(projectRoot, 'supabase', 'migrations');
const migration3Path = join(migrationsDir, '202612220003_module_settings_admin_rpc.sql');
const migration1Path = join(migrationsDir, '202612220001_cap_phase1_settings.sql');
const migration2Path = join(migrationsDir, '202612220002_cap_phase1_security_remediation.sql');
const rollback3Path = join(projectRoot, 'supabase', 'rollbacks', '202612220003_module_settings_admin_rpc.rollback.sql');
const rollback2Path = join(projectRoot, 'supabase', 'rollbacks', '202612220002_cap_phase1_security_remediation.rollback.sql');
const rollback1Path = join(projectRoot, 'supabase', 'rollbacks', '202612220001_cap_phase1_settings.rollback.sql');
const verificationPath = join(projectRoot, 'supabase', 'verification', 'phase1_read_only_verification.sql');
const operationalPath = join(projectRoot, 'supabase', 'release-notes', 'phase-1-operational-sequence.md');
const releaseNote3Path = join(projectRoot, 'supabase', 'release-notes', '202612220003_module_settings_admin_rpc.md');
const releaseNote1Path = join(projectRoot, 'supabase', 'release-notes', '202612220001_cap_phase1_settings.md');
const releaseNote2Path = join(projectRoot, 'supabase', 'release-notes', '202612220002_cap_phase1_security_remediation.md');
const adminPortalPath = join(projectRoot, 'src', 'components', 'admin', 'AdminPortal.tsx');
const settingsPanelPath = join(projectRoot, 'src', 'components', 'admin', 'SystemSettingsPanel.tsx');

const migration3 = readFileSync(migration3Path, 'utf8');
const migration1 = readFileSync(migration1Path, 'utf8');
const migration2 = readFileSync(migration2Path, 'utf8');
const rollback3 = readFileSync(rollback3Path, 'utf8');
const rollback2 = readFileSync(rollback2Path, 'utf8');
const rollback1 = readFileSync(rollback1Path, 'utf8');
const operational = readFileSync(operationalPath, 'utf8');
const releaseNote3 = readFileSync(releaseNote3Path, 'utf8');
const releaseNote1 = readFileSync(releaseNote1Path, 'utf8');
const releaseNote2 = readFileSync(releaseNote2Path, 'utf8');
const adminPortal = readFileSync(adminPortalPath, 'utf8');
const settingsPanel = readFileSync(settingsPanelPath, 'utf8');

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

const migration3Sql = stripSqlComments(migration3);
const migration1Sql = stripSqlComments(migration1);
const migration2Sql = stripSqlComments(migration2);
const rollback3Sql = stripSqlComments(rollback3);
const rollback2Sql = stripSqlComments(rollback2);
const rollback1Sql = stripSqlComments(rollback1);
const migrationFiles = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'));

const NON_CAP_SWITCHES = [
  ['hall_ticket_enabled', 'Hall Ticket module'],
  ['score_card_enabled', 'Score Card module'],
  ['score_card_published', 'Publish Score Card'],
  ['exam_enabled', 'Examination module'],
  ['documents_enabled', 'Document uploads'],
  ['notices_enabled', 'Notices'],
  ['results_enabled', 'Results'],
] as const;
const ALLOWED_KEYS = [...NON_CAP_SWITCHES.map(([key]) => key), 'announcement_text'];

function functionParts(name: string, sql: string = migration3Sql): { attributes: string; body: string } {
  const pattern = new RegExp(
    `CREATE OR REPLACE FUNCTION public\\.${name}\\(([\\s\\S]*?)\\$function\\$([\\s\\S]*?)\\$function\\$`,
    'i',
  );
  const match = sql.match(pattern);
  if (!match) throw new Error(`Function ${name} was not found.`);
  return { attributes: match[1], body: match[2] };
}

describe('migration 202612220003 — file shape and safety scope', () => {
  it('is a single transaction in supabase/migrations with its rollback kept outside', () => {
    expect(existsSync(migration3Path)).toBe(true);
    expect(existsSync(rollback3Path)).toBe(true);
    expect(migrationFiles.filter((name) => name.startsWith('202612220003')).length).toBe(1);
    expect(migrationFiles.some((name) => name.includes('rollback'))).toBe(false);
    expect(migration3Sql).toMatch(/^\s*BEGIN;/i);
    expect(migration3Sql).toMatch(/COMMIT;\s*$/i);
    expect(migration3Sql).toMatch(/BEGIN;\s*SET LOCAL lock_timeout = '5s';/i);
  });

  it('does not change any module_settings row, enable CAP, or add table grants/policies', () => {
    const topLevelSql = migration3Sql.replace(/CREATE OR REPLACE FUNCTION[\s\S]*?\$function\$;/i, ' ');
    expect(topLevelSql).not.toMatch(/INSERT INTO/i);
    expect(topLevelSql).not.toMatch(/UPDATE\s+public\./i);
    expect(topLevelSql).not.toMatch(/DELETE FROM/i);
    expect(topLevelSql).not.toMatch(/ALTER TABLE/i);
    expect(topLevelSql).not.toMatch(/CREATE POLICY|DROP POLICY/i);
    expect(topLevelSql).not.toMatch(/(?:GRANT|REVOKE)[^;]*ON TABLE/i);
    expect(migration3Sql).not.toMatch(/'true'::jsonb/i);
    expect(migration3Sql).not.toMatch(/is_active\s*=\s*true/i);
    expect(migration3Sql).not.toMatch(/GRANT[^;]*ON TABLE public\.module_settings/i);
  });

  it('preserves the existing CAP RPCs and student RPCs (never redefines them)', () => {
    for (const existing of [
      'admin_set_cap_module_enabled',
      'admin_save_cap_cycle',
      'admin_emergency_close_cap_module',
      'admin_lift_cap_emergency_close',
      'submit_cap_registration',
      'save_cap_options',
    ]) {
      expect(migration3Sql).not.toMatch(new RegExp(`FUNCTION public\\.${existing}\\(`, 'i'));
    }
    expect(migration3Sql).not.toMatch(/v_registration\.status <> 'submitted'/i);
  });
});

describe('migration 202612220003 — BLK-1 admin-verified module settings RPC', () => {
  const { attributes, body } = functionParts('admin_set_module_setting');

  it('is SECURITY DEFINER with an empty search_path and schema-qualified references', () => {
    expect(migration3Sql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.admin_set_module_setting\(p_key text, p_value jsonb\)\s+RETURNS jsonb\s+LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = ''/i,
    );
    expect(attributes).toContain('SET search_path = \'\'');
    expect(body).toMatch(/FROM public\.profiles p/i);
    expect(body).toMatch(/UPDATE public\.module_settings/i);
    expect(body).not.toMatch(/FROM\s+profiles\b/i);
    expect(body).not.toMatch(/UPDATE\s+module_settings\b/i);
    expect(body).toContain('(SELECT auth.uid())');
  });

  it('rejects unauthorized users server-side using profiles.role', () => {
    expect(body).toMatch(
      /IF NOT EXISTS \(\s*SELECT 1\s+FROM public\.profiles p\s+WHERE p\.id = \(SELECT auth\.uid\(\)\)\s+AND p\.role IN \('admin', 'super_admin'\)\s*\) THEN\s+RAISE EXCEPTION 'Admin access required';/i,
    );
    expect(body.indexOf("p.role IN ('admin', 'super_admin')")).toBeGreaterThan(-1);
    expect(body.indexOf("p.role IN ('admin', 'super_admin')")).toBeLessThan(body.indexOf('UPDATE public.module_settings'));
  });

  it('validates the allowed setting keys server-side: all seven switches plus announcement_text, no CAP keys', () => {
    expect(body).toMatch(/IF p_key IS NULL OR p_key NOT IN \(/i);
    const allowlistBlock = body.match(/p_key NOT IN \(([\s\S]*?)\)/i)?.[1] ?? '';
    const allowlistedKeys = [...allowlistBlock.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    expect(allowlistedKeys).toEqual([...ALLOWED_KEYS].sort((a, b) => allowlistBlock.indexOf(`'${a}'`) - allowlistBlock.indexOf(`'${b}'`)));
    expect(new Set(allowlistedKeys).size).toBe(8);
    for (const key of ALLOWED_KEYS) {
      expect(body).toContain(`'${key}'`);
    }
    expect(body).not.toContain("'cap_registration_enabled'");
    expect(body).not.toContain("'cap_option_form_enabled'");
    expect(allowlistedKeys).toHaveLength(8);
    expect(body).toMatch(/RAISE EXCEPTION 'Unsupported module setting';/i);
  });

  it('type-validates values: booleans for switches, bounded string for announcement_text', () => {
    expect(body).toMatch(/IF p_key = 'announcement_text' THEN/i);
    expect(body).toMatch(/jsonb_typeof\(p_value\) <> 'string'/i);
    expect(body).toMatch(/jsonb_typeof\(p_value\) <> 'boolean'/i);
    expect(body).toMatch(/char_length\(v_text\) > 2000/i);
    expect(body).toMatch(/RAISE EXCEPTION 'Module switches must be true or false';/i);
    expect(body).toMatch(/v_value := to_jsonb\(v_text\);/i);
  });

  it('updates only value/updated_at for an existing row and returns the stored value', () => {
    expect(body).toMatch(/UPDATE public\.module_settings\s+SET value = v_value,\s+updated_at = now\(\)\s+WHERE key = p_key;/i);
    expect(body).toMatch(/GET DIAGNOSTICS v_updated = ROW_COUNT;/i);
    expect(body).toMatch(/IF v_updated = 0 THEN\s+RAISE EXCEPTION 'Module setting not found';/i);
    expect(body).toMatch(/RETURN v_value;/i);
  });

  it('revokes PUBLIC/anon EXECUTE and grants EXECUTE only to authenticated', () => {
    const revokeIndex = migration3Sql.search(/REVOKE ALL ON FUNCTION public\.admin_set_module_setting\(text, jsonb\) FROM PUBLIC, anon, authenticated;/i);
    const grantIndex = migration3Sql.search(/GRANT EXECUTE ON FUNCTION public\.admin_set_module_setting\(text, jsonb\) TO authenticated;/i);
    expect(revokeIndex).toBeGreaterThan(-1);
    expect(grantIndex).toBeGreaterThan(revokeIndex);
    expect(migration3Sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_set_module_setting\([^)]*\)\s+TO[^;]*(?:PUBLIC|anon)/i);
  });
});

describe('MED-1 — lock_timeout consistency across Phase 1 migrations', () => {
  it('sets the same local lock_timeout in migrations 001, 002 and 003', () => {
    for (const sql of [migration1Sql, migration2Sql, migration3Sql]) {
      expect(sql).toMatch(/BEGIN;\s*SET LOCAL lock_timeout = '5s';/i);
    }
  });
});

describe('MED-2 — rollback R1 aborts while remediation migration 002 is still applied', () => {
  it('adds an executable order guard that detects migration 002 objects before any rollback statement', () => {
    expect(rollback1Sql).toMatch(/DO \$rollback_order_guard\$/);
    const guardStart = rollback1Sql.indexOf('DO $rollback_order_guard$');
    const guardEnd = rollback1Sql.indexOf('$rollback_order_guard$;', guardStart);
    const guard = rollback1Sql.slice(guardStart, guardEnd);
    expect(guard).toContain("to_regprocedure('public.admin_save_cap_cycle(uuid, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz)') IS NOT NULL");
    expect(guard).toContain("to_regprocedure('public.prevent_cap_audit_log_mutation()') IS NOT NULL");
    expect(guard).toContain('prevent_cap_audit_log_mutation_row_trigger');
    expect(guard).toContain("RAISE EXCEPTION 'ABORT: remediation migration 202612220002_cap_phase1_security_remediation is still applied");
    expect(guard).toContain('202612220002_cap_phase1_security_remediation.rollback.sql first');
    expect(guard).toContain('R3 → R2 → R1');
    expect(guard).not.toContain('actor_email');
    expect(guard).not.toContain('actor_role');

    const firstRollbackStatement = rollback1Sql.indexOf('CREATE TEMP TABLE cap_phase1_baseline');
    expect(guardStart).toBeLessThan(firstRollbackStatement);
    expect(guardStart).toBeLessThan(rollback1Sql.indexOf('DROP TRIGGER IF EXISTS cap_audit_log_trigger'));
    expect(guardStart).toBeLessThan(rollback1Sql.indexOf('DROP FUNCTION IF EXISTS public.admin_set_cap_module_enabled'));
  });

  it('keeps the required R3 → R2 → R1 order and the R2-before-R1 instruction', () => {
    expect(rollback1).toContain('R3 → R2 → R1');
    expect(rollback1).toContain('supabase/rollbacks/202612220002_cap_phase1_security_remediation.rollback.sql');
    expect(rollback1).toContain('supabase/rollbacks/202612220003_module_settings_admin_rpc.rollback.sql');
    expect(rollback2).toContain('R3 → R2 → R1');
    expect(rollback3).toContain('R3 → R2 → R1');
  });

  it('R2 and R3 rollbacks enforce the same order and drop only their own objects', () => {
    expect(rollback2Sql).toMatch(/DO \$rollback_order_guard\$[\s\S]*?to_regprocedure\('public\.admin_set_module_setting\(text, jsonb\)'\) IS NOT NULL[\s\S]*?RAISE EXCEPTION 'ABORT: migration 202612220003_module_settings_admin_rpc is still applied/i);
    expect(rollback3Sql).toMatch(/DROP FUNCTION IF EXISTS public\.admin_set_module_setting\(text, jsonb\);/i);
    expect(rollback3Sql).not.toMatch(/INSERT INTO|DELETE FROM|UPDATE\s+public\./i);
    expect(rollback3Sql).not.toMatch(/GRANT[^;]*ON TABLE/i);
    expect(rollback3).toMatch(/MANUAL-ONLY/i);
    expect(rollback3).toContain('202612220003_module_settings_admin_rpc.rollback.sql');
  });
});

describe('MED-3 — documented safe operational sequence', () => {
  it('documents apply 001 → 002 → 003 before deploying the app', () => {
    expect(operational).toMatch(/Apply migrations 001 then 002, then 003, before deploying the app/i);
    const forwardSection = operational.match(/### Production forward sequence([\s\S]*?)### Production rollback sequence/i)?.[1] ?? '';
    expect(forwardSection.indexOf('202612220001_cap_phase1_settings.sql')).toBeGreaterThan(-1);
    expect(forwardSection.indexOf('202612220001_cap_phase1_settings.sql')).toBeLessThan(forwardSection.indexOf('202612220002_cap_phase1_security_remediation.sql'));
    expect(forwardSection.indexOf('202612220002_cap_phase1_security_remediation.sql')).toBeLessThan(forwardSection.indexOf('202612220003_module_settings_admin_rpc.sql'));
    expect(forwardSection.indexOf('202612220003_module_settings_admin_rpc.sql')).toBeLessThan(forwardSection.indexOf('deploy the Phase 1 application build'));
  });

  it('documents reverting the app before rollback and executing R2 before R1', () => {
    expect(operational).toMatch(/Revert the application before executing any rollback/i);
    expect(operational).toContain('R3 → R2 → R1');
    expect(operational).toMatch(/execute rollback R2 before R1/i);
    const rollbackSection = operational.match(/### Production rollback sequence([\s\S]*?)### Emergency notes/i)?.[1] ?? '';
    expect(rollbackSection.indexOf('Revert the application first')).toBeGreaterThan(-1);
    expect(rollbackSection.indexOf('Revert the application first')).toBeLessThan(rollbackSection.indexOf('Execute rollback **R3**'));
    expect(rollbackSection.indexOf('Execute rollback **R3**')).toBeLessThan(rollbackSection.indexOf('Execute rollback **R2**'));
    expect(rollbackSection.indexOf('Execute rollback **R2**')).toBeLessThan(rollbackSection.indexOf('Execute rollback **R1**'));
  });

  it('clearly identifies staging and production prerequisites', () => {
    expect(operational).toMatch(/### Staging prerequisites/i);
    expect(operational).toMatch(/### Staging forward sequence/i);
    expect(operational).toMatch(/### Production prerequisites/i);
    expect(operational).toMatch(/### Production forward sequence/i);
    expect(operational).toMatch(/### Production rollback sequence/i);
    expect(operational).toMatch(/Staging sign-off/i);
    expect(operational).toMatch(/DBA\/owner approval/i);
    expect(operational).toMatch(/cap_registration_enabled/);
    expect(operational).toMatch(/cap_option_form_enabled/);
    expect(operational).toMatch(/remain `false`|reading `false`|both `false`/i);
    expect(operational).not.toMatch(/SET value\s*=\s*'true'/i);
  });

  it('cross-links the operational sequence from all Phase 1 release notes', () => {
    for (const note of [releaseNote1, releaseNote2, releaseNote3]) {
      expect(note).toContain('phase-1-operational-sequence.md');
    }
    expect(releaseNote1).toMatch(/lock_timeout/i);
    expect(releaseNote2).toMatch(/R3 → R2 → R1/);
    expect(releaseNote3).toContain('admin_set_module_setting');
    expect(releaseNote3).toMatch(/SECURITY DEFINER/);
    expect(releaseNote3).toMatch(/SET search_path = ''/);
    expect(releaseNote3).toMatch(/Admin access required/);
    expect(releaseNote3).toMatch(/Unsupported module setting/);
    for (const key of ALLOWED_KEYS) {
      expect(releaseNote3).toContain(key);
    }
    expect(releaseNote3).toMatch(/not applied by this change|repository-only/i);
  });
});

describe('MED-4 — read-only baseline verification requirements retained and improved', () => {
  it('ships a SELECT-only verification script outside migrations and rollbacks', () => {
    expect(existsSync(verificationPath)).toBe(true);
    expect(migrationFiles.some((name) => name.includes('verification'))).toBe(false);
    const sql = stripSqlComments(readFileSync(verificationPath, 'utf8'));
    const statements = sql.split(';').map((statement) => statement.trim()).filter(Boolean);
    expect(statements.length).toBeGreaterThanOrEqual(8);
    for (const statement of statements) {
      expect(statement).toMatch(/^SELECT\b/i);
      expect(statement).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|GRANT|REVOKE|TRUNCATE|BEGIN|COMMIT|ROLLBACK|DO|CALL|SET)\b/i);
    }
  });

  it('covers the full baseline: migrations, module_settings inventory, CAP off, policies, grants, functions/ACLs, triggers and rollback detection', () => {
    const raw = readFileSync(verificationPath, 'utf8');
    expect(raw).toContain('supabase_migrations.schema_migrations');
    expect(raw).toContain('FROM public.module_settings');
    expect(raw).toContain('cap_registration_enabled');
    expect(raw).toContain('cap_option_form_enabled');
    expect(raw).toContain('pg_policies');
    expect(raw).toContain('information_schema.table_privileges');
    expect(raw).toContain('information_schema.column_privileges');
    expect(raw).toContain('pg_get_functiondef');
    expect(raw).toContain('aclexplode');
    expect(raw).toContain('pg_trigger');
    expect(raw).toContain('to_regprocedure');
    expect(raw).toContain('admin_set_module_setting');
    expect(raw).toMatch(/not executed by|NOT executed/i);
    expect(raw).toMatch(/baseline/i);
  });
});

describe('application wiring for BLK-1', () => {
  it('AdminPortal delegates System Settings to the RPC-backed panel and keeps no direct module_settings writes', () => {
    expect(adminPortal).toContain("import { SystemSettingsPanel } from '@/components/admin/SystemSettingsPanel'");
    expect(adminPortal).toContain('<SystemSettingsPanel settings={moduleSettings} onSettingsChange={setModuleSettings} />');
    expect(adminPortal).not.toMatch(/\.from\('module_settings'\)\s*\.(?:update|insert|upsert)\(/);
    expect(adminPortal).not.toContain('JSON.stringify(event.target.value)');
  });

  it('SystemSettingsPanel saves every switch and announcement_text through admin_set_module_setting only', () => {
    expect(settingsPanel).toContain("rpc('admin_set_module_setting'");
    expect(settingsPanel).not.toMatch(/\.from\('module_settings'\)/);
    expect(settingsPanel).not.toContain('updated_at');
    for (const [key, label] of NON_CAP_SWITCHES) {
      expect(settingsPanel).toContain(`'${key}'`);
      expect(settingsPanel).toContain(`'${label}'`);
    }
    expect(settingsPanel).toContain("'announcement_text'");
    expect(settingsPanel).toMatch(/role="alert"/);
  });
});

function emptySettings(): ModuleSettings {
  return {
    hall_ticket_enabled: false,
    score_card_enabled: false,
    score_card_published: false,
    exam_enabled: false,
    documents_enabled: false,
    notices_enabled: false,
    results_enabled: false,
    announcement_text: '',
  };
}

function renderPanel(initial: ModuleSettings = emptySettings()) {
  function Harness() {
    const [settings, setSettings] = useState<ModuleSettings>(initial);
    return <SystemSettingsPanel settings={settings} onSettingsChange={setSettings} />;
  }
  return render(<Harness />);
}

function successClient() {
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => ({ data: args.p_value, error: null }));
  const from = vi.fn();
  return { rpc, from };
}

afterEach(() => cleanup());

describe('SystemSettingsPanel — authorized admin updates', () => {
  it('saves each of the seven switches through admin_set_module_setting and never calls a table update', async () => {
    const { rpc, from } = successClient();
    createClientMock.mockReturnValue({ rpc, from });
    renderPanel();

    for (const [key, label] of NON_CAP_SWITCHES) {
      const checkbox = screen.getByLabelText(label) as HTMLInputElement;
      expect(checkbox.checked).toBe(false);
      fireEvent.click(checkbox);
      await waitFor(() => expect(checkbox.checked).toBe(true));
      expect(rpc).toHaveBeenLastCalledWith('admin_set_module_setting', { p_key: key, p_value: true });
    }
    expect(rpc).toHaveBeenCalledTimes(7);
    expect(from).not.toHaveBeenCalled();
    for (const [name, args] of rpc.mock.calls) {
      expect(name).toBe('admin_set_module_setting');
      expect(Object.keys(args).sort()).toEqual(['p_key', 'p_value']);
    }

    const first = screen.getByLabelText('Hall Ticket module') as HTMLInputElement;
    fireEvent.click(first);
    await waitFor(() => expect(first.checked).toBe(false));
    expect(rpc).toHaveBeenLastCalledWith('admin_set_module_setting', { p_key: 'hall_ticket_enabled', p_value: false });
  });

  it('saves announcement_text on blur through admin_set_module_setting and skips unchanged blurs', async () => {
    const { rpc, from } = successClient();
    createClientMock.mockReturnValue({ rpc, from });
    renderPanel({ ...emptySettings(), announcement_text: 'Existing announcement' });

    const textarea = screen.getByLabelText('Announcement text') as HTMLTextAreaElement;
    expect(textarea.value).toBe('Existing announcement');
    fireEvent.blur(textarea);
    expect(rpc).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: 'Updated announcement' } });
    fireEvent.blur(textarea);
    await waitFor(() => {
      expect(rpc).toHaveBeenCalledWith('admin_set_module_setting', {
        p_key: 'announcement_text',
        p_value: 'Updated announcement',
      });
    });
    expect((await screen.findByRole('status')).textContent).toContain('Announcement text saved.');
    expect(textarea.value).toBe('Updated announcement');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(from).not.toHaveBeenCalled();
  });
});

describe('SystemSettingsPanel — unauthorized users and invalid keys', () => {
  it('shows the server rejection for an unauthorized caller and leaves the switch unchanged', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'Admin access required' } }));
    const from = vi.fn();
    createClientMock.mockReturnValue({ rpc, from });
    renderPanel();

    const checkbox = screen.getByLabelText('Notices') as HTMLInputElement;
    fireEvent.click(checkbox);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Admin access required');
    expect(checkbox.checked).toBe(false);
    expect(from).not.toHaveBeenCalled();
  });

  it('surfaces server rejection for an unsupported key and an invalid announcement value', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'Unsupported module setting' } })
      .mockResolvedValueOnce({ data: null, error: { message: 'Announcement text must be a string' } });
    const from = vi.fn();
    createClientMock.mockReturnValue({ rpc, from });
    renderPanel({ ...emptySettings(), announcement_text: '' });

    fireEvent.click(screen.getByLabelText('Results'));
    expect((await screen.findByRole('alert')).textContent).toContain('Unsupported module setting');
    expect((screen.getByLabelText('Results') as HTMLInputElement).checked).toBe(false);

    const textarea = screen.getByLabelText('Announcement text') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Notice' } });
    fireEvent.blur(textarea);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Announcement text must be a string');
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(from).not.toHaveBeenCalled();
  });
});
