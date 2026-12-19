import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Static compatibility tests for migration 202612190002_harden_exam_grants.sql.
 *
 * These tests read SQL and application source text only. They do not connect to
 * Supabase, execute SQL, or prove live database security. A passing suite means
 * the migration text and the current application code are consistent with the
 * documented assumptions; it does not verify live grants, RLS policies, function
 * bodies, or data.
 *
 * Several tests intentionally assert that a known risk is still present in the
 * migration (for example, table-level INSERT/UPDATE on exam_questions still
 * covers correct_option). If a future migration fixes the risk, update the
 * corresponding test and the review notes together.
 */

const projectRoot = process.cwd();
const migrationsDir = join(projectRoot, 'supabase', 'migrations');
const migrationPath = join(migrationsDir, '202612190002_harden_exam_grants.sql');
const rollbackPath = join(projectRoot, 'supabase', 'rollbacks', '202612190002_harden_exam_grants.rollback.sql');
const srcDir = join(projectRoot, 'src');

const migration = readFileSync(migrationPath, 'utf8');
const rollback = readFileSync(rollbackPath, 'utf8');

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

const executableSql = stripSqlComments(migration);
const rollbackSql = stripSqlComments(rollback);

const migrationFiles = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'));
const allExecutableMigrations = migrationFiles
  .map((name) => stripSqlComments(readFileSync(join(migrationsDir, name), 'utf8')))
  .join('\n');

function readSource(relativePath: string): string {
  return readFileSync(join(srcDir, relativePath), 'utf8');
}

function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      if (entry === '__tests__') continue;
      files.push(...listSourceFiles(fullPath));
      continue;
    }
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry)) continue;
    if (/\.(ts|tsx)$/.test(entry)) files.push(fullPath);
  }
  return files;
}

const sourceFiles = listSourceFiles(srcDir).map((filePath) => ({
  path: filePath,
  content: readFileSync(filePath, 'utf8'),
}));

function extractSelects(source: string, table: string): string[] {
  const pattern = new RegExp(`\\.from\\(['"]${table}['"]\\)\\s*\\.select\\(['"]([^'"]+)['"]\\)`, 'g');
  return Array.from(source.matchAll(pattern), (match) => match[1]);
}

function topLevelColumns(selectList: string): string[] {
  const columns: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of selectList) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      columns.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) columns.push(current.trim());
  return columns.filter((column) => column.length > 0 && !column.includes('('));
}

const examQuestionSelectGrant = [
  'id', 'exam_id', 'day_id', 'question_number', 'section',
  'category', 'difficulty', 'prompt', 'options', 'marks',
];

describe('migration 202612190002 — static shape and scope', () => {
  it('is a single transaction and does not touch profiles or module_settings grants', () => {
    expect(executableSql).toMatch(/^\s*BEGIN;/i);
    expect(executableSql).toMatch(/COMMIT;\s*$/i);
    expect(executableSql).not.toMatch(/(?:GRANT|REVOKE)[^;]*public\.(?:profiles|module_settings)/i);
    expect(executableSql).not.toMatch(/ALTER TABLE public\.(?:profiles|module_settings)/i);
  });

  it('does not create migration 202612190003 or place the rollback in supabase/migrations', () => {
    expect(migrationFiles.some((name) => name.startsWith('202612190003'))).toBe(false);
    expect(migrationFiles.some((name) => name.includes('rollback'))).toBe(false);
    expect(existsSync(rollbackPath)).toBe(true);
  });
});

describe('migration 202612190002 — table grants', () => {
  it('revokes broad table grants from PUBLIC, anon, and authenticated on all six exam tables', () => {
    expect(executableSql).toMatch(
      /REVOKE ALL PRIVILEGES ON TABLE[\s\S]*?public\.applications[\s\S]*?public\.exams[\s\S]*?public\.exam_days[\s\S]*?public\.exam_questions[\s\S]*?public\.exam_attempts[\s\S]*?public\.exam_answers[\s\S]*?FROM PUBLIC, anon, authenticated;/i,
    );
  });

  it('grants only the documented least-privilege table access to authenticated', () => {
    expect(executableSql).toMatch(/GRANT SELECT, INSERT, UPDATE ON TABLE public\.applications TO authenticated;/i);
    expect(executableSql).toMatch(/GRANT SELECT, INSERT, UPDATE ON TABLE public\.exams TO authenticated;/i);
    expect(executableSql).toMatch(/GRANT SELECT, UPDATE ON TABLE public\.exam_days TO authenticated;/i);
    expect(executableSql).toMatch(/GRANT SELECT ON TABLE public\.exam_attempts, public\.exam_answers TO authenticated;/i);
    expect(executableSql).not.toMatch(/GRANT[^;]*\bTO\s+(?:anon|PUBLIC)\b/i);
    expect(executableSql).not.toMatch(
      /GRANT ALL[^;]*ON TABLE public\.(?:applications|exams|exam_days|exam_questions|exam_attempts|exam_answers)/i,
    );
  });

  it('grants column-level SELECT on exam_questions without correct_option', () => {
    expect(executableSql).toMatch(
      /GRANT SELECT \(id, exam_id, day_id, question_number, section, category, difficulty, prompt, options, marks\)\s*ON TABLE public\.exam_questions TO authenticated;/i,
    );
    expect(executableSql).toMatch(
      /REVOKE ALL \(correct_option\) ON TABLE public\.exam_questions FROM PUBLIC, anon, authenticated;/i,
    );
  });
});

describe('migration 202612190002 — known risk: exam_questions correct_option write access', () => {
  it('still grants table-level INSERT and UPDATE on exam_questions, which includes correct_option', () => {
    // PostgreSQL table-level privileges include every column. A column-level
    // REVOKE does not subtract from a table-level GRANT, so authenticated can
    // still write correct_option whenever RLS allows the row.
    expect(executableSql).toMatch(/GRANT INSERT, UPDATE ON TABLE public\.exam_questions TO authenticated;/i);
    expect(executableSql).not.toMatch(/GRANT (?:INSERT|UPDATE)\s*\([^)]*\)\s*ON TABLE public\.exam_questions/i);
    expect(executableSql).not.toMatch(/REVOKE (?:INSERT|UPDATE)[^;]*correct_option/i);
  });

  it('does not define an admin-only RLS policy for exam_questions in this migration', () => {
    expect(executableSql).not.toMatch(/CREATE POLICY[^;]*ON public\.exam_questions/i);
    expect(executableSql).not.toMatch(/ALTER TABLE public\.exam_questions ENABLE ROW LEVEL SECURITY/i);
  });

  it('documents that the admin UI writes correct_option directly to exam_questions', () => {
    const examAdmin = readSource('components/admin/ExamAdminPanel.tsx');
    expect(examAdmin).toContain(".from('exam_questions').update(row)");
    expect(examAdmin).toContain(".from('exam_questions').insert(newRows)");
    expect(examAdmin).toContain('correct_option: normalizeCorrectOption');
  });
});

describe('migration 202612190002 — known risk: exam_attempts score visibility', () => {
  it('grants table-level SELECT on exam_attempts and exam_answers, including score and expiry columns', () => {
    expect(executableSql).toMatch(/GRANT SELECT ON TABLE public\.exam_attempts, public\.exam_answers TO authenticated;/i);
    expect(executableSql).not.toMatch(/GRANT SELECT\s*\([^)]*\)\s*ON TABLE public\.exam_attempts/i);
  });

  it('relies on an app-side result_published filter for student score display', () => {
    const studentModule = readSource('components/student/StudentModulePage.tsx');
    expect(studentModule).toContain(".from('exam_attempts')");
    expect(studentModule).toContain("'id,exam_id,exam_day_id,score,total_marks,status,submitted_at'");
    expect(studentModule).toContain(".eq('result_published', true)");
  });

  it('does not define an RLS policy for exam_attempts in this migration', () => {
    expect(executableSql).not.toMatch(/CREATE POLICY[^;]*ON public\.exam_attempts/i);
  });
});

describe('migration 202612190002 — known risk: RLS assumptions', () => {
  it('does not enable row level security on any of the six exam tables', () => {
    for (const table of ['applications', 'exams', 'exam_days', 'exam_questions', 'exam_attempts', 'exam_answers']) {
      expect(executableSql).not.toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`, 'i'));
    }
  });

  it('creates only the exam_days_admin_manage policy and no policies for the other five tables', () => {
    const createdPolicies = executableSql.match(/CREATE POLICY[^;]*ON public\.\w+/gi) ?? [];
    expect(createdPolicies).toHaveLength(1);
    expect(createdPolicies[0]).toMatch(/ON public\.exam_days/i);
  });

  it('references live policies that are not defined in any repository migration', () => {
    expect(allExecutableMigrations).not.toMatch(
      /CREATE POLICY[^;]*ON public\.(?:applications|exams|exam_questions|exam_attempts|exam_answers)/i,
    );
    expect(allExecutableMigrations).not.toMatch(/CREATE POLICY\s+exam_days_public_published_select/i);
    expect(migration).toContain('exam_days_public_published_select');
  });

  it('does not assert RLS status or policy existence before changing grants', () => {
    expect(executableSql).not.toMatch(/pg_policies|relrowsecurity|pg_class/i);
  });
});

describe('migration 202612190002 — known risk: legacy RPC dependencies and missing signatures', () => {
  it('revokes and alters legacy overloads without existence guards', () => {
    expect(executableSql).toContain('REVOKE ALL PRIVILEGES ON FUNCTION public.start_exam_attempt(uuid, uuid)');
    expect(executableSql).toContain('REVOKE ALL PRIVILEGES ON FUNCTION public.start_exam_day(uuid, uuid)');
    expect(executableSql).toContain('REVOKE ALL PRIVILEGES ON FUNCTION public.save_exam_answer(uuid, uuid, text, boolean)');
    expect(executableSql).toContain('REVOKE ALL PRIVILEGES ON FUNCTION public.submit_exam_attempt(uuid, jsonb)');
    expect(executableSql).toContain('REVOKE ALL PRIVILEGES ON FUNCTION public.enforce_student_capacity()');
    expect(executableSql).toContain("ALTER FUNCTION public.start_exam_attempt(uuid, uuid) SET search_path = ''");
    expect(executableSql).toContain("ALTER FUNCTION public.submit_exam_attempt(uuid) SET search_path = ''");
    expect(executableSql).toContain("ALTER FUNCTION public.enforce_student_capacity() SET search_path = ''");
    expect(executableSql).not.toMatch(/to_regprocedure/i);
    expect(executableSql).not.toMatch(/DROP FUNCTION/i);
    expect(executableSql.match(/IF EXISTS/gi) ?? []).toHaveLength(1);
  });

  it('assumes legacy function bodies exist live but does not define them in repository migrations', () => {
    for (const name of ['start_exam_attempt', 'start_exam_day', 'submit_exam_attempt', 'enforce_student_capacity']) {
      expect(allExecutableMigrations).not.toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\b`, 'i'));
    }
    expect(allExecutableMigrations).not.toMatch(
      /CREATE OR REPLACE FUNCTION public\.save_exam_answer\(\s*p_attempt_id uuid,\s*p_question_id uuid,\s*p_selected_option text,\s*p_marked_for_review boolean\s*\)/i,
    );
  });

  it('calls only the current exam RPC signatures from application code', () => {
    const rpcNames = new Set<string>();
    for (const file of sourceFiles) {
      for (const match of file.content.matchAll(/\.rpc\(\s*['"]([^'"]+)['"]/g)) {
        rpcNames.add(match[1]);
      }
    }

    expect(rpcNames.has('start_exam_day_attempt')).toBe(true);
    expect(rpcNames.has('save_exam_answer')).toBe(true);
    expect(rpcNames.has('submit_exam_attempt')).toBe(true);
    expect(rpcNames.has('admin_list_exam_questions')).toBe(true);

    for (const legacy of [
      'start_exam_attempt',
      'start_exam_day',
      'enforce_student_capacity',
      'admin_upsert_exam_question',
      'admin_delete_exam_question',
      'admin_list_exam_days',
      'admin_upsert_exam_day',
      'admin_list_exam_submissions',
      'admin_publish_exam_results',
    ]) {
      expect(rpcNames.has(legacy)).toBe(false);
    }

    const examSchedule = readSource('components/student/ExamSchedule.tsx');
    const saveCall = examSchedule.match(/\.rpc\(\s*['"]save_exam_answer['"]\s*,\s*\{([\s\S]*?)\}\s*\)/);
    expect(saveCall).not.toBeNull();
    for (const arg of ['p_attempt_id', 'p_question_id', 'p_selected_option', 'p_marked_for_review', 'p_current_question']) {
      expect(saveCall?.[1]).toContain(arg);
    }

    const submitCall = examSchedule.match(/\.rpc\(\s*['"]submit_exam_attempt['"]\s*,\s*\{([\s\S]*?)\}\s*\)/);
    expect(submitCall).not.toBeNull();
    expect(submitCall?.[1]).toContain('p_attempt_id');
    expect(submitCall?.[1]).not.toContain('p_question_id');
  });

  it('resolves admin RPC signatures from pg_proc but does not filter prokind or revoke from authenticated', () => {
    expect(executableSql).toContain('SELECT p.oid::regprocedure AS sig');
    expect(executableSql).toContain('FROM pg_proc p');
    expect(executableSql).not.toMatch(/p\.prokind/i);
    expect(executableSql).toMatch(/REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC, anon/i);
    expect(executableSql).not.toMatch(/REVOKE ALL PRIVILEGES ON FUNCTION %s FROM PUBLIC, anon, authenticated/i);
  });
});

describe('migration 202612190002 — known risk: exam_days admin permissions', () => {
  it('creates a FOR ALL admin policy on exam_days but grants only SELECT and UPDATE', () => {
    expect(executableSql).toMatch(/CREATE POLICY exam_days_admin_manage ON public\.exam_days\s+FOR ALL TO authenticated/i);
    expect(executableSql).toMatch(/GRANT SELECT, UPDATE ON TABLE public\.exam_days TO authenticated;/i);
    expect(executableSql).not.toMatch(/GRANT[^;]*\b(?:INSERT|DELETE)\b[^;]*ON TABLE public\.exam_days/i);
  });

  it('checks admin and super_admin roles in both USING and WITH CHECK', () => {
    const policyMatch = executableSql.match(/CREATE POLICY exam_days_admin_manage[\s\S]*?;/i);
    expect(policyMatch).not.toBeNull();
    const policy = policyMatch?.[0] ?? '';
    expect(policy).toMatch(/USING\s*\(/i);
    expect(policy).toMatch(/WITH CHECK\s*\(/i);
    expect(policy.match(/profile\.role IN \('admin', 'super_admin'\)/g) ?? []).toHaveLength(2);
  });

  it('depends on the live exam_days_public_published_select policy for student reads', () => {
    expect(migration).toContain('exam_days_public_published_select');
    expect(allExecutableMigrations).not.toMatch(/CREATE POLICY\s+exam_days_public_published_select/i);
  });
});

describe('migration 202612190002 — known risk: column-level ACL limitations', () => {
  it('revokes table-level privileges but only one column-level privilege', () => {
    const columnRevokes = executableSql.match(/REVOKE ALL\s*\([^)]*\)\s*ON TABLE/gi) ?? [];
    expect(columnRevokes).toHaveLength(1);
    expect(columnRevokes[0]).toMatch(/correct_option/i);
  });

  it('does not inspect or revoke existing column ACLs before granting', () => {
    expect(executableSql).not.toMatch(/attacl|column_privileges|pg_attribute/i);
  });

  it('does not grant column-level write access that excludes correct_option', () => {
    expect(executableSql).not.toMatch(/GRANT (?:INSERT|UPDATE)\s*\([^)]*\)\s*ON TABLE public\.exam_questions/i);
  });
});

describe('migration 202612190002 — application compatibility (static)', () => {
  it('covers every exam_questions column selected by the student exam UI', () => {
    const examSchedule = readSource('components/student/ExamSchedule.tsx');
    const selects = extractSelects(examSchedule, 'exam_questions');
    expect(selects.length).toBeGreaterThan(0);
    for (const select of selects) {
      for (const column of topLevelColumns(select)) {
        expect(examQuestionSelectGrant).toContain(column);
      }
    }
    expect(examSchedule).toContain(".eq('exam_id', examId)");
    expect(examSchedule).toContain(".eq('day_id', day.id)");
    expect(examQuestionSelectGrant).toContain('exam_id');
    expect(examQuestionSelectGrant).toContain('day_id');
  });

  it('covers the embedded exam_questions(marks) read used by the admin exam-days panel', () => {
    const examDays = readSource('components/admin/ExamDaysPanel.tsx');
    expect(examDays).toContain('exam_questions(marks)');
    expect(examQuestionSelectGrant).toContain('marks');
    expect(examQuestionSelectGrant).toContain('day_id');
  });

  it('does not select correct_option directly from exam_questions in application code', () => {
    for (const file of sourceFiles) {
      for (const select of extractSelects(file.content, 'exam_questions')) {
        expect(select, file.path).not.toMatch(/correct_option/i);
      }
      expect(file.content, file.path).not.toMatch(/\.select\([^)]*correct_option/i);
    }
    const examAdmin = readSource('components/admin/ExamAdminPanel.tsx');
    expect(examAdmin).toContain("rpc('admin_list_exam_questions'");
  });

  it('does not write exam_attempts or exam_answers directly from application code', () => {
    for (const file of sourceFiles) {
      expect(file.content, file.path).not.toMatch(
        /\.from\(['"](?:exam_attempts|exam_answers)['"]\)\s*\.(?:insert|update|upsert|delete)\(/,
      );
    }
    const examSchedule = readSource('components/student/ExamSchedule.tsx');
    expect(examSchedule).toContain("rpc('start_exam_day_attempt'");
    expect(examSchedule).toContain("rpc('save_exam_answer'");
    expect(examSchedule).toContain("rpc('submit_exam_attempt'");
  });

  it('covers the exam_days columns read and updated by the admin exam-days panel', () => {
    const examDays = readSource('components/admin/ExamDaysPanel.tsx');
    const selects = extractSelects(examDays, 'exam_days');
    expect(selects.length).toBeGreaterThan(0);
    expect(selects.flatMap(topLevelColumns)).toEqual(expect.arrayContaining([
      'id', 'day_number', 'title', 'scheduled_date', 'start_time', 'end_time', 'duration_minutes', 'is_published',
    ]));
    expect(examDays).toContain('scheduled_date: patch.scheduled_date');
    expect(examDays).toContain('start_time: patch.start_time');
    expect(examDays).toContain('end_time: patch.end_time');
    expect(examDays).toContain('duration_minutes: patch.duration_minutes');
    expect(executableSql).toMatch(/GRANT SELECT, UPDATE ON TABLE public\.exam_days TO authenticated;/i);
  });

  it('covers the exams and applications columns read and written by the app', () => {
    const examAdmin = readSource('components/admin/ExamAdminPanel.tsx');
    const examSelects = extractSelects(examAdmin, 'exams');
    expect(examSelects.length).toBeGreaterThan(0);
    expect(examSelects.flatMap(topLevelColumns)).toEqual(expect.arrayContaining([
      'id', 'code', 'title', 'description', 'duration_minutes', 'total_marks', 'passing_marks', 'is_published',
    ]));
    expect(examAdmin).toContain(".from('exams').update(payload)");
    expect(examAdmin).toContain(".from('exams').insert(payload)");
    expect(executableSql).toMatch(/GRANT SELECT, INSERT, UPDATE ON TABLE public\.exams TO authenticated;/i);

    const adminPortal = readSource('components/admin/AdminPortal.tsx');
    const applicationSelects = extractSelects(adminPortal, 'applications');
    expect(applicationSelects.length).toBeGreaterThan(0);
    expect(applicationSelects.flatMap(topLevelColumns)).toEqual(expect.arrayContaining([
      'id', 'application_number', 'user_id', 'status', 'personal_data', 'academic_data', 'created_at',
    ]));
    expect(adminPortal).toContain(".from('applications').update({ status, updated_at:");
    expect(executableSql).toMatch(/GRANT SELECT, INSERT, UPDATE ON TABLE public\.applications TO authenticated;/i);
  });

  it('covers the exam_attempts columns read by the admin submissions panel and student results page', () => {
    const submissions = readSource('components/admin/ExamSubmissionsPanel.tsx');
    const submissionSelects = extractSelects(submissions, 'exam_attempts');
    expect(submissionSelects.length).toBeGreaterThan(0);
    expect(submissionSelects.flatMap(topLevelColumns)).toEqual(expect.arrayContaining([
      'id', 'exam_id', 'application_id', 'user_id', 'started_at', 'expires_at', 'submitted_at', 'score', 'total_marks', 'status',
    ]));
    expect(submissions).toContain('exams(code,title)');

    const studentModule = readSource('components/student/StudentModulePage.tsx');
    const studentSelects = extractSelects(studentModule, 'exam_attempts');
    expect(studentSelects.length).toBeGreaterThan(0);
    expect(studentSelects.flatMap(topLevelColumns)).toEqual(expect.arrayContaining([
      'id', 'exam_id', 'exam_day_id', 'score', 'total_marks', 'status', 'submitted_at',
    ]));
    expect(executableSql).toMatch(/GRANT SELECT ON TABLE public\.exam_attempts, public\.exam_answers TO authenticated;/i);
  });
});

describe('migration 202612190002 — rollback plan coverage', () => {
  it('is a manual-only file outside supabase/migrations with a safety guard', () => {
    expect(existsSync(rollbackPath)).toBe(true);
    expect(migrationFiles.some((name) => name.includes('rollback'))).toBe(false);
    expect(rollback).toMatch(/MANUAL-ONLY/i);
    expect(rollback).toMatch(/RAISE EXCEPTION/i);
    expect(rollback).toMatch(/Do NOT move this file into supabase\/migrations/i);
  });

  it('does not drop functions or modify rows', () => {
    expect(rollback).not.toMatch(/DROP\s+FUNCTION/i);
    expect(rollback).not.toMatch(/\b(?:DELETE\s+FROM|TRUNCATE)\b/i);
    expect(rollbackSql).not.toMatch(/\b(?:DELETE\s+FROM|TRUNCATE)\b/i);
  });

  it('drops only the exam_days_admin_manage policy created by the forward migration', () => {
    const dropPolicies = rollbackSql.match(/DROP POLICY[^;]*;/gi) ?? [];
    expect(dropPolicies).toHaveLength(1);
    expect(dropPolicies[0]).toMatch(/exam_days_admin_manage ON public\.exam_days/i);
  });

  it('does not touch profiles or module_settings grants', () => {
    expect(rollbackSql).not.toMatch(/(?:GRANT|REVOKE)[^;]*public\.(?:profiles|module_settings)/i);
  });

  it('restores the documented pre-migration table grants', () => {
    expect(rollback).toMatch(/GRANT ALL PRIVILEGES ON TABLE public\.applications, public\.exams, public\.exam_days TO anon, authenticated;/i);
    expect(rollback).toMatch(/GRANT ALL PRIVILEGES ON TABLE public\.exam_questions, public\.exam_attempts, public\.exam_answers TO anon;/i);
    expect(rollback).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.exam_questions, public\.exam_attempts, public\.exam_answers TO authenticated;/i);
  });

  it('restores the correct_option column grant and the exam_days policy', () => {
    expect(rollback).toMatch(/GRANT ALL \(correct_option\) ON TABLE public\.exam_questions TO PUBLIC, anon, authenticated;/i);
    expect(rollback).toMatch(/DROP POLICY IF EXISTS exam_days_admin_manage ON public\.exam_days;/i);
  });

  it('restores search_path and EXECUTE grants for the exam RPCs', () => {
    expect(rollback).toMatch(/ALTER FUNCTION public\.start_exam_attempt\(uuid, uuid\) SET search_path = public;/i);
    expect(rollback).toMatch(/ALTER FUNCTION public\.start_exam_day_attempt\(uuid, uuid\) SET search_path = public;/i);
    expect(rollback).toMatch(/ALTER FUNCTION public\.save_exam_answer\(uuid, uuid, text, boolean, integer\) SET search_path = public;/i);
    expect(rollback).toMatch(/ALTER FUNCTION public\.submit_exam_attempt\(uuid\) SET search_path = public;/i);
    expect(rollback).toMatch(/ALTER FUNCTION public\.enforce_student_capacity\(\) SET search_path = public;/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.start_exam_attempt\(uuid, uuid\) TO PUBLIC, anon, authenticated;/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.start_exam_day\(uuid, uuid\) TO PUBLIC, anon, authenticated;/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.start_exam_day_attempt\(uuid, uuid\) TO PUBLIC, anon, authenticated;/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.save_exam_answer\(uuid, uuid, text, boolean, integer\) TO PUBLIC, anon, authenticated;/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.submit_exam_attempt\(uuid\) TO PUBLIC, anon, authenticated;/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.save_exam_answer\(uuid, uuid, text, boolean\) TO PUBLIC, anon, authenticated;/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.submit_exam_attempt\(uuid, jsonb\) TO PUBLIC, anon, authenticated;/i);
    expect(rollback).toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_list_exam_questions\(uuid\) TO PUBLIC, anon, authenticated;/i);
  });

  it('does not re-open enforce_student_capacity() beyond the 202612190001 state', () => {
    expect(rollback).toMatch(/enforce_student_capacity/);
    expect(rollback).toMatch(/202612190001/);
    expect(rollbackSql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.enforce_student_capacity\(\)/i);
  });

  it('documents baseline capture and post-rollback verification queries', () => {
    expect(rollback).toContain('information_schema.role_table_grants');
    expect(rollback).toContain('information_schema.column_privileges');
    expect(rollback).toContain('pg_policies');
    expect(rollback).toContain('pg_get_functiondef');
    expect(rollback).toContain('aclexplode');
    expect(rollback).toContain('relrowsecurity');
  });
});
