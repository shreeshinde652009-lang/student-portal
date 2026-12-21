// @vitest-environment node

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const migrationSql = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261221000000_cap_option_form_submission_lock.sql'),
  'utf8',
)

const ids = {
  student: '11111111-1111-4111-8111-111111111111',
  otherStudent: '22222222-2222-4222-8222-222222222222',
  admin: '33333333-3333-4333-8333-333333333333',
  activeSetting: 'aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  inactiveSetting: 'aaaaaaa2-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  application: 'bbbbbbb1-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  otherApplication: 'bbbbbbb2-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
  registration: 'ccccccc1-cccc-4ccc-8ccc-ccccccccccc1',
  otherRegistration: 'ccccccc2-cccc-4ccc-8ccc-ccccccccccc2',
  approvedCollege: 'ddddddd1-dddd-4ddd-8ddd-ddddddddddd1',
  pendingCollege: 'ddddddd2-dddd-4ddd-8ddd-ddddddddddd2',
  courseA: 'eeeeeee1-eeee-4eee-8eee-eeeeeeeeeee1',
  courseB: 'eeeeeee2-eeee-4eee-8eee-eeeeeeeeeee2',
  courseC: 'eeeeeee3-eeee-4eee-8eee-eeeeeeeeeee3',
  archivedCourse: 'eeeeeee4-eeee-4eee-8eee-eeeeeeeeeee4',
  pendingCollegeCourse: 'eeeeeee5-eeee-4eee-8eee-eeeeeeeeeee5',
  missingCourse: 'eeeeeee6-eeee-4eee-8eee-eeeeeeeeeee6',
} as const

const bootstrapSql = `
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end
$$;

create schema auth;
create function auth.uid() returns uuid
language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;

create table public.profiles (
  id uuid primary key,
  role text not null default 'student'
);

create table public.applications (
  id uuid primary key,
  user_id uuid not null,
  course_name text,
  created_at timestamptz not null default now()
);

create table public.colleges (
  id uuid primary key,
  code text,
  name text,
  district text,
  address text,
  status text not null default 'approved'
);

create table public.courses (
  id uuid primary key,
  college_id uuid not null references public.colleges(id),
  code text,
  name text,
  duration_years integer,
  seat_capacity integer,
  status text not null default 'active'
);

create table public.module_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table public.cap_settings (
  id uuid primary key,
  name text not null,
  is_active boolean not null default false,
  registration_opens_at timestamptz,
  registration_closes_at timestamptz,
  option_form_opens_at timestamptz,
  option_form_closes_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.cap_registrations (
  id uuid primary key,
  application_id uuid not null unique references public.applications(id),
  cap_setting_id uuid not null references public.cap_settings(id),
  status text not null default 'draft',
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.cap_options (
  id uuid primary key default gen_random_uuid(),
  registration_id uuid not null references public.cap_registrations(id) on delete cascade,
  course_id uuid not null references public.courses(id),
  preference_rank integer not null,
  created_at timestamptz not null default now(),
  unique (registration_id, course_id),
  unique (registration_id, preference_rank)
);

create or replace function public.save_cap_options(p_registration_id uuid, p_course_ids uuid[])
returns integer
language sql
as $$ select 0 $$;

grant select on public.profiles, public.applications to authenticated;
grant select on public.cap_registrations, public.cap_options to authenticated;

alter table public.cap_registrations enable row level security;
alter table public.cap_options enable row level security;

create policy cap_registrations_select_own on public.cap_registrations
for select to authenticated
using (
  exists (
    select 1 from public.applications a
    where a.id = application_id and a.user_id = (select auth.uid())
  )
);

create policy cap_registrations_select_admin on public.cap_registrations
for select to authenticated
using (
  exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role in ('admin', 'super_admin')
  )
);

create policy cap_options_select_own on public.cap_options
for select to authenticated
using (
  exists (
    select 1 from public.cap_registrations r
    join public.applications a on a.id = r.application_id
    where r.id = registration_id and a.user_id = (select auth.uid())
  )
);

create policy cap_options_select_admin on public.cap_options
for select to authenticated
using (
  exists (
    select 1 from public.cap_registrations r
    join public.profiles p on p.id = (select auth.uid())
    where r.id = registration_id and p.role in ('admin', 'super_admin')
  )
);
`

type SaveResult = {
  saved_count: number
  option_form_status: 'draft' | 'submitted'
  saved_at: string
  submitted_at: string | null
}

const db = new PGlite()

async function configureIdentity(userId: string | null) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ''])
}

async function asRole<T>(role: 'authenticated' | 'anon', userId: string | null, run: () => Promise<T>) {
  await configureIdentity(userId)
  await db.exec(`set role ${role}`)
  try {
    return await run()
  } finally {
    await db.exec('reset role')
  }
}

async function saveOptions(userId: string | null, courseIds: string[] | null, mode: string) {
  return asRole('authenticated', userId, async () => {
    const result = await db.query<{ result: SaveResult }>(
      'select public.save_cap_options($1::uuid[], $2::text) as result',
      [courseIds, mode],
    )
    return result.rows[0].result
  })
}

function timestampMs(value: string | Date | null | undefined) {
  if (!value) return Number.NaN
  return value instanceof Date ? value.getTime() : Date.parse(value)
}

async function snapshotOptions(registrationId: string = ids.registration) {
  const result = await db.query<{ course_id: string; preference_rank: number }>(
    'select course_id, preference_rank from public.cap_options where registration_id = $1 order by preference_rank',
    [registrationId],
  )
  return result.rows
}

async function snapshotRegistration(registrationId: string = ids.registration) {
  const result = await db.query<{
    option_form_status?: string
    option_form_submitted_at?: string | Date | null
    status: string
  }>('select * from public.cap_registrations where id = $1', [registrationId])
  return result.rows[0]
}

async function resetFixtures() {
  await db.exec(`
    delete from public.cap_options;
    delete from public.cap_registrations;
    delete from public.applications;
    delete from public.courses;
    delete from public.colleges;
    delete from public.cap_settings;
    delete from public.module_settings;
    delete from public.profiles;

    insert into public.profiles (id, role) values
      ('${ids.student}', 'student'),
      ('${ids.otherStudent}', 'student'),
      ('${ids.admin}', 'admin');

    insert into public.applications (id, user_id, course_name, created_at) values
      ('${ids.application}', '${ids.student}', 'Linux CS', now() - interval '2 days'),
      ('${ids.otherApplication}', '${ids.otherStudent}', 'Linux CS', now() - interval '1 day');

    insert into public.colleges (id, code, name, status) values
      ('${ids.approvedCollege}', 'C1', 'Approved College', 'approved'),
      ('${ids.pendingCollege}', 'C2', 'Pending College', 'pending');

    insert into public.courses (id, college_id, code, name, status) values
      ('${ids.courseA}', '${ids.approvedCollege}', 'K1', 'Course A', 'active'),
      ('${ids.courseB}', '${ids.approvedCollege}', 'K2', 'Course B', 'active'),
      ('${ids.courseC}', '${ids.approvedCollege}', 'K3', 'Course C', 'active'),
      ('${ids.archivedCourse}', '${ids.approvedCollege}', 'K4', 'Archived Course', 'archived'),
      ('${ids.pendingCollegeCourse}', '${ids.pendingCollege}', 'K5', 'Pending College Course', 'active');

    insert into public.cap_settings (
      id, name, is_active, registration_opens_at, registration_closes_at,
      option_form_opens_at, option_form_closes_at
    ) values (
      '${ids.activeSetting}', 'CAP 2026', true, now() - interval '2 days', now() - interval '1 day',
      now() - interval '1 hour', now() + interval '1 hour'
    );

    insert into public.module_settings (key, value) values ('cap_registration_enabled', 'true'::jsonb);

    insert into public.cap_registrations (
      id, application_id, cap_setting_id, status, submitted_at
    ) values
      ('${ids.registration}', '${ids.application}', '${ids.activeSetting}', 'submitted', now() - interval '1 day'),
      ('${ids.otherRegistration}', '${ids.otherApplication}', '${ids.activeSetting}', 'submitted', now() - interval '1 day');
  `)
}

beforeAll(async () => {
  await db.exec(bootstrapSql)
  await db.exec(migrationSql)
})

afterAll(async () => {
  await db.close()
})

beforeEach(async () => {
  await db.exec('reset role')
  await resetFixtures()
})

describe('CAP option form migration and RPC security', () => {
  it('replaces the registration-id RPC with one execute path for authenticated users only', async () => {
    const columns = await db.query<{ column_name: string; is_nullable: string; column_default: string | null }>(
      `select column_name, is_nullable, column_default
       from information_schema.columns
       where table_schema = 'public' and table_name = 'cap_registrations'
         and column_name in ('option_form_status', 'option_form_submitted_at')
       order by column_name`,
    )
    expect(columns.rows).toEqual([
      { column_name: 'option_form_status', is_nullable: 'NO', column_default: "'draft'::text" },
      { column_name: 'option_form_submitted_at', is_nullable: 'YES', column_default: null },
    ])

    const oldFunction = await db.query(
      `select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'save_cap_options'
         and pg_get_function_identity_arguments(p.oid) = 'p_registration_id uuid, p_course_ids uuid[]'`,
    )
    expect(oldFunction.rows).toHaveLength(0)

    const newFunction = await db.query<{ args: string; prosecdef: boolean; config: string[] | null }>(
      `select pg_get_function_identity_arguments(p.oid) as args, p.prosecdef,
              p.proconfig as config
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'save_cap_options'`,
    )
    expect(newFunction.rows).toEqual([
      { args: 'p_course_ids uuid[], p_mode text', prosecdef: true, config: ['search_path=""'] },
    ])

    const privileges = await db.query<{ role: string; allowed: boolean }>(
      `select r.role, has_function_privilege(r.role, 'public.save_cap_options(uuid[], text)', 'EXECUTE') as allowed
       from (values ('anon'), ('authenticated')) as r(role)`,
    )
    expect(privileges.rows).toEqual([
      { role: 'anon', allowed: false },
      { role: 'authenticated', allowed: true },
    ])
  })

  it('can be reapplied without losing persisted submission state', async () => {
    await saveOptions(ids.student, [ids.courseA], 'final')
    await db.exec(migrationSql)

    const registration = await snapshotRegistration()
    expect(registration.option_form_status).toBe('submitted')
    expect(registration.option_form_submitted_at).toBeTruthy()
    expect(await snapshotOptions()).toEqual([{ course_id: ids.courseA, preference_rank: 1 }])
  })

  it('enforces persisted submission consistency at the table level', async () => {
    await expect(db.exec(`
      update public.cap_registrations
      set option_form_status = 'submitted', option_form_submitted_at = null
      where id = '${ids.registration}'
    `)).rejects.toThrow(/cap_registrations_option_form_submission_consistency_check/)
  })

  it('lets an authenticated student save an ordered draft for their own registration', async () => {
    const result = await saveOptions(ids.student, [ids.courseB, ids.courseA], 'draft')

    expect(result.saved_count).toBe(2)
    expect(result.option_form_status).toBe('draft')
    expect(result.submitted_at).toBeNull()
    expect(Date.parse(result.saved_at)).not.toBeNaN()
    expect(await snapshotOptions()).toEqual([
      { course_id: ids.courseB, preference_rank: 1 },
      { course_id: ids.courseA, preference_rank: 2 },
    ])
    const registration = await snapshotRegistration()
    expect(registration.option_form_status).toBe('draft')
    expect(registration.option_form_submitted_at).toBeNull()
  })

  it('replaces the full preference list atomically on a later draft save', async () => {
    await saveOptions(ids.student, [ids.courseA, ids.courseB], 'draft')
    await saveOptions(ids.student, [ids.courseC, ids.courseA], 'draft')

    expect(await snapshotOptions()).toEqual([
      { course_id: ids.courseC, preference_rank: 1 },
      { course_id: ids.courseA, preference_rank: 2 },
    ])
  })

  it('allows a draft, then locks the Option Form permanently on final submission', async () => {
    await saveOptions(ids.student, [ids.courseA], 'draft')
    const finalResult = await saveOptions(ids.student, [ids.courseC, ids.courseB], 'final')

    expect(finalResult.saved_count).toBe(2)
    expect(finalResult.option_form_status).toBe('submitted')
    expect(finalResult.submitted_at).toBe(finalResult.saved_at)
    expect(await snapshotOptions()).toEqual([
      { course_id: ids.courseC, preference_rank: 1 },
      { course_id: ids.courseB, preference_rank: 2 },
    ])
    const registration = await snapshotRegistration()
    expect(registration.option_form_status).toBe('submitted')
    expect(timestampMs(registration.option_form_submitted_at)).toBe(timestampMs(finalResult.submitted_at))
  })

  it.each(['final', 'draft'])('rejects a later %s save after final submission and preserves the snapshot', async (mode) => {
    const finalResult = await saveOptions(ids.student, [ids.courseA, ids.courseB], 'final')

    await expect(saveOptions(ids.student, [ids.courseC], mode)).rejects.toThrow(/already been submitted/)
    expect(await snapshotOptions()).toEqual([
      { course_id: ids.courseA, preference_rank: 1 },
      { course_id: ids.courseB, preference_rank: 2 },
    ])
    const registration = await snapshotRegistration()
    expect(registration.option_form_status).toBe('submitted')
    expect(timestampMs(registration.option_form_submitted_at)).toBe(timestampMs(finalResult.submitted_at))
  })

  it('rolls back the preference rewrite when final validation fails', async () => {
    await saveOptions(ids.student, [ids.courseA], 'draft')

    await expect(saveOptions(ids.student, [ids.courseB, ids.archivedCourse], 'final')).rejects.toThrow(
      /Choose distinct active courses from approved colleges/,
    )
    expect(await snapshotOptions()).toEqual([{ course_id: ids.courseA, preference_rank: 1 }])
    const registration = await snapshotRegistration()
    expect(registration.option_form_status).toBe('draft')
    expect(registration.option_form_submitted_at).toBeNull()
  })

  it('requires authentication', async () => {
    await expect(saveOptions(null, [ids.courseA], 'draft')).rejects.toThrow(/Authentication required/)
    expect(await snapshotOptions()).toEqual([])
  })

  it('denies anonymous execution at the function privilege layer', async () => {
    await expect(asRole('anon', ids.student, () => db.query(
      'select public.save_cap_options($1::uuid[], $2::text)',
      [[ids.courseA], 'draft'],
    ))).rejects.toThrow(/permission denied/i)
  })

  it('derives the writer from auth.uid() and never lets one student alter another registration', async () => {
    await saveOptions(ids.otherStudent, [ids.courseC, ids.courseB], 'draft')

    expect(await snapshotOptions(ids.registration)).toEqual([])
    expect(await snapshotOptions(ids.otherRegistration)).toEqual([
      { course_id: ids.courseC, preference_rank: 1 },
      { course_id: ids.courseB, preference_rank: 2 },
    ])
    expect((await snapshotRegistration(ids.registration)).option_form_status).toBe('draft')
    expect((await snapshotRegistration(ids.otherRegistration)).option_form_status).toBe('draft')
  })

  it('rejects a student with no registration without writing anything', async () => {
    await db.exec(`delete from public.cap_registrations where id = '${ids.otherRegistration}'`)

    await expect(saveOptions(ids.otherStudent, [ids.courseA], 'final')).rejects.toThrow(/Registration not found/)
    expect(await snapshotOptions(ids.registration)).toEqual([])
  })

  it.each(['draft', 'locked'])('rejects a CAP registration in %s status', async (status) => {
    await db.exec(`update public.cap_registrations set status = '${status}' where id = '${ids.registration}'`)

    await expect(saveOptions(ids.student, [ids.courseA], 'draft')).rejects.toThrow()
    expect(await snapshotOptions()).toEqual([])
  })

  it('rejects saves when CAP is disabled by module settings', async () => {
    await db.exec(`
      update public.module_settings set value = 'false'::jsonb where key = 'cap_registration_enabled'
    `)

    await expect(saveOptions(ids.student, [ids.courseA], 'draft')).rejects.toThrow(/currently disabled/)
    expect(await snapshotOptions()).toEqual([])
  })
})

describe('CAP option form cycle and deadline enforcement', () => {
  it('rejects an inactive CAP cycle even if its dates are open', async () => {
    await db.exec(`update public.cap_settings set is_active = false where id = '${ids.activeSetting}'`)

    await expect(saveOptions(ids.student, [ids.courseA], 'draft')).rejects.toThrow(
      /not available for this CAP cycle/,
    )
    expect(await snapshotOptions()).toEqual([])
  })

  it('rejects an active cycle whose registration belongs to a different cycle', async () => {
    await db.exec(`
      insert into public.cap_settings (
        id, name, is_active, option_form_opens_at, option_form_closes_at
      ) values (
        '${ids.inactiveSetting}', 'CAP 2027', true, now() - interval '1 hour', now() + interval '1 hour'
      );
      update public.cap_settings set is_active = false where id = '${ids.activeSetting}';
    `)

    await expect(saveOptions(ids.student, [ids.courseA], 'draft')).rejects.toThrow(
      /not available for this CAP cycle/,
    )
  })

  it('rejects before the Option Form opens', async () => {
    await db.exec(`
      update public.cap_settings
      set option_form_opens_at = now() + interval '1 hour',
          option_form_closes_at = now() + interval '2 hours'
      where id = '${ids.activeSetting}'
    `)

    await expect(saveOptions(ids.student, [ids.courseA], 'draft')).rejects.toThrow(/has not opened yet/)
    expect(await snapshotOptions()).toEqual([])
  })

  it('rejects after the Option Form deadline', async () => {
    await db.exec(`
      update public.cap_settings
      set option_form_opens_at = now() - interval '2 hours',
          option_form_closes_at = now() - interval '1 minute'
      where id = '${ids.activeSetting}'
    `)

    await expect(saveOptions(ids.student, [ids.courseA], 'final')).rejects.toThrow(/deadline has passed/)
    expect(await snapshotOptions()).toEqual([])
    const registration = await snapshotRegistration()
    expect(registration.option_form_submitted_at).toBeNull()
  })
})

describe('CAP option form input validation', () => {
  it.each([
    { label: 'null list', courseIds: null, mode: 'draft', message: /Select at least one preference/ },
    { label: 'empty list', courseIds: [], mode: 'draft', message: /Select at least one preference/ },
    { label: 'invalid mode', courseIds: [ids.courseA], mode: 'publish', message: /Invalid option form mode/ },
    { label: 'duplicate course', courseIds: [ids.courseA, ids.courseA], mode: 'draft', message: /Duplicate course preferences/ },
    { label: 'null element', courseIds: [ids.courseA, null], mode: 'draft', message: /Choose distinct active courses/ },
    { label: 'unknown course', courseIds: [ids.missingCourse], mode: 'draft', message: /Choose distinct active courses/ },
    { label: 'archived course', courseIds: [ids.archivedCourse], mode: 'draft', message: /Choose distinct active courses/ },
    { label: 'course at pending college', courseIds: [ids.pendingCollegeCourse], mode: 'final', message: /Choose distinct active courses/ },
  ])('rejects $label without changing stored preferences', async ({ courseIds, mode, message }) => {
    await saveOptions(ids.student, [ids.courseA], 'draft')

    await expect(
      saveOptions(ids.student, courseIds as string[] | null, mode),
    ).rejects.toThrow(message)
    expect(await snapshotOptions()).toEqual([{ course_id: ids.courseA, preference_rank: 1 }])
    expect((await snapshotRegistration()).option_form_status).toBe('draft')
  })

  it('accepts exactly 20 preferences and rejects 21', async () => {
    const courseIds: string[] = []
    for (let index = 0; index < 21; index += 1) {
      const suffix = String(index + 1).padStart(12, '0')
      const courseId = `ffffffff-ffff-4fff-8fff-${suffix}`
      courseIds.push(courseId)
      await db.query(
        `insert into public.courses (id, college_id, code, name, status)
         values ($1::uuid, $2::uuid, $3, $4, 'active')`,
        [courseId, ids.approvedCollege, `X${index}`, `Extra Course ${index}`],
      )
    }

    await expect(saveOptions(ids.student, courseIds, 'draft')).rejects.toThrow(/maximum of 20/)
    expect(await snapshotOptions()).toEqual([])

    const twenty = courseIds.slice(0, 20)
    const result = await saveOptions(ids.student, twenty, 'draft')
    expect(result.saved_count).toBe(20)
    expect(await snapshotOptions()).toHaveLength(20)
  })
})

describe('CAP option form RLS and read access', () => {
  it('keeps student and admin SELECT access while blocking direct writes to preferences', async () => {
    await saveOptions(ids.student, [ids.courseA], 'draft')
    await saveOptions(ids.otherStudent, [ids.courseB], 'draft')

    const ownRows = await asRole('authenticated', ids.student, () => db.query<{ id: string }>(
      'select id from public.cap_registrations order by id',
    ))
    expect(ownRows.rows).toEqual([{ id: ids.registration }])

    const adminRows = await asRole('authenticated', ids.admin, () => db.query<{ id: string; option_form_status: string }>(
      'select id, option_form_status from public.cap_registrations order by id',
    ))
    expect(adminRows.rows).toEqual([
      { id: ids.registration, option_form_status: 'draft' },
      { id: ids.otherRegistration, option_form_status: 'draft' },
    ])

    const adminOptions = await asRole('authenticated', ids.admin, () => db.query(
      'select course_id from public.cap_options order by course_id',
    ))
    expect(adminOptions.rows).toHaveLength(2)

    await expect(asRole('authenticated', ids.student, () => db.query(
      `insert into public.cap_options (registration_id, course_id, preference_rank)
       values ($1::uuid, $2::uuid, 9)`,
      [ids.registration, ids.courseC],
    ))).rejects.toThrow(/permission denied/i)

    await expect(asRole('authenticated', ids.student, () => db.query(
      `update public.cap_registrations set option_form_status = 'draft' where id = $1::uuid`,
      [ids.otherRegistration],
    ))).rejects.toThrow(/permission denied/i)

    await expect(asRole('authenticated', ids.student, () => db.query(
      `delete from public.cap_options where registration_id = $1::uuid`,
      [ids.registration],
    ))).rejects.toThrow(/permission denied/i)
  })

  it('keeps anonymous table reads denied', async () => {
    await expect(asRole('anon', null, () => db.query(
      'select option_form_status from public.cap_registrations',
    ))).rejects.toThrow(/permission denied/i)
  })
})
