// @vitest-environment node

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const migrationSql = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261223000000_exam_email_otp_verification.sql'),
  'utf8',
)

const ids = {
  student: '11111111-1111-4111-8111-111111111111',
  otherStudent: '22222222-2222-4222-8222-222222222222',
  application: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  otherApplication: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  exam: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  upcomingExam: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
  examDay: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
  examDayTwo: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
} as const

const HASHES = {
  first: 'a'.repeat(64),
  second: 'b'.repeat(64),
  third: 'c'.repeat(64),
  fourth: 'd'.repeat(64),
  fifth: 'e'.repeat(64),
  sixth: 'f'.repeat(64),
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

create table auth.users (
  id uuid primary key,
  email text
);

create function auth.uid() returns uuid
language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create function auth.jwt() returns jsonb
language sql stable
as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;

grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant execute on function auth.jwt() to anon, authenticated;
grant usage on schema public to anon, authenticated;

create table public.applications (
  id uuid primary key,
  user_id uuid not null references auth.users(id)
);

create table public.hall_ticket_details (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id),
  status text not null default 'published'
);

create table public.exams (
  id uuid primary key,
  total_marks integer not null default 100,
  duration_minutes integer not null default 60,
  is_published boolean not null default true,
  starts_at timestamptz,
  ends_at timestamptz
);

create table public.exam_days (
  id uuid primary key,
  exam_id uuid not null references public.exams(id),
  duration_minutes integer not null default 45,
  is_published boolean not null default true
);

create table public.exam_questions (
  id uuid primary key default gen_random_uuid(),
  day_id uuid not null references public.exam_days(id),
  marks integer not null default 1
);

create table public.exam_attempts (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id),
  exam_day_id uuid references public.exam_days(id),
  application_id uuid not null references public.applications(id),
  user_id uuid not null,
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status text not null check (status in ('active', 'submitted', 'expired')),
  total_marks integer
);

create unique index exam_attempts_exam_day_application_key
  on public.exam_attempts (exam_day_id, application_id)
  where exam_day_id is not null;
`

const db = new PGlite()

async function configureRequest(userId: string | null, sessionId: string | null) {
  const claims = userId
    ? JSON.stringify(sessionId ? { sub: userId, session_id: sessionId } : { sub: userId })
    : ''
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ''])
  await db.query("select set_config('request.jwt.claims', $1, false)", [claims])
}

async function asRole<T>(
  role: 'authenticated' | 'anon' | 'service_role',
  run: () => Promise<T>,
): Promise<T> {
  await db.exec(`set role ${role}`)
  try {
    return await run()
  } finally {
    await db.exec('reset role')
  }
}

type ChallengeResult = { challenge_id: string; expires_at: string }
type VerifyResult =
  | { verified: true; verification_id: string; expires_at: string }
  | { verified: false; reason: 'not_found' | 'expired' | 'attempts_exhausted' | 'invalid_code' }

async function createChallenge(params: {
  userId?: string
  applicationId?: string
  examId?: string
  examDayId?: string | null
  codeHash: string
}) {
  await configureRequest(null, null)
  return asRole('service_role', async () => {
    const result = await db.query<{ result: ChallengeResult }>(
      `select public.create_exam_verification_challenge($1::uuid, $2::uuid, $3::uuid, $4::text, $5::uuid) as result`,
      [
        params.userId ?? ids.student,
        params.applicationId ?? ids.application,
        params.examId ?? ids.exam,
        params.codeHash,
        params.examDayId ?? null,
      ],
    )
    return result.rows[0].result
  })
}

async function verifyCode(params: {
  userId?: string
  challengeId: string
  codeHash: string
  sessionId?: string
}) {
  await configureRequest(null, null)
  return asRole('service_role', async () => {
    const result = await db.query<{ result: VerifyResult }>(
      `select public.verify_exam_verification($1::uuid, $2::uuid, $3::text, $4::text) as result`,
      [params.userId ?? ids.student, params.challengeId, params.codeHash, params.sessionId ?? 'sess-1'],
    )
    return result.rows[0].result
  })
}

async function verifyNewChallenge(params: {
  userId?: string
  examId?: string
  examDayId?: string | null
  codeHash: string
  sessionId?: string
}) {
  const challenge = await createChallenge(params)
  const verified = await verifyCode({
    userId: params.userId,
    challengeId: challenge.challenge_id,
    codeHash: params.codeHash,
    sessionId: params.sessionId,
  })
  if (!verified.verified) {
    throw new Error(`Expected verification to succeed, got ${verified.reason}`)
  }
  return { challenge, verification: verified }
}

async function backdateChallenges(minutes: number) {
  await db.query(
    `update public.exam_verification_challenges
        set created_at = created_at - make_interval(mins => $1),
            expires_at = expires_at - make_interval(mins => $1)`,
    [minutes],
  )
}

async function startExamAttempt(params: {
  userId?: string
  sessionId?: string | null
  examId?: string
  applicationId?: string
}) {
  await configureRequest(params.userId ?? ids.student, params.sessionId === undefined ? 'sess-1' : params.sessionId)
  return asRole('authenticated', async () => {
    const result = await db.query<{ attempt_id: string; expires_at: string; status: string }>(
      `select * from public.start_exam_attempt($1::uuid, $2::uuid)`,
      [params.examId ?? ids.exam, params.applicationId ?? ids.application],
    )
    return result.rows[0]
  })
}

async function startExamDayAttempt(params: {
  userId?: string
  sessionId?: string | null
  examDayId?: string
  applicationId?: string
}) {
  await configureRequest(params.userId ?? ids.student, params.sessionId === undefined ? 'sess-1' : params.sessionId)
  return asRole('authenticated', async () => {
    const result = await db.query<{ attempt_id: string; expires_at: string; status: string }>(
      `select * from public.start_exam_day_attempt($1::uuid, $2::uuid)`,
      [params.examDayId ?? ids.examDay, params.applicationId ?? ids.application],
    )
    return result.rows[0]
  })
}

async function attemptsCount() {
  const result = await db.query<{ count: number }>('select count(*)::int as count from public.exam_attempts')
  return result.rows[0].count
}

async function seedFixtures() {
  await db.exec(`
    delete from public.exam_identity_verifications;
    delete from public.exam_verification_challenges;
    delete from public.exam_attempts;
    delete from public.exam_questions;
    delete from public.exam_days;
    delete from public.hall_ticket_details;
    delete from public.exams;
    delete from public.applications;
    delete from auth.users;

    insert into auth.users (id, email) values
      ('${ids.student}', 'student@example.com'),
      ('${ids.otherStudent}', 'other@example.com');

    insert into public.applications (id, user_id) values
      ('${ids.application}', '${ids.student}'),
      ('${ids.otherApplication}', '${ids.otherStudent}');

    insert into public.hall_ticket_details (application_id, status) values
      ('${ids.application}', 'published'),
      ('${ids.otherApplication}', 'draft');

    insert into public.exams (id, total_marks, duration_minutes, is_published, starts_at, ends_at) values
      ('${ids.exam}', 100, 60, true, null, null),
      ('${ids.upcomingExam}', 50, 30, true, now() + interval '1 day', null);

    insert into public.exam_days (id, exam_id, duration_minutes, is_published) values
      ('${ids.examDay}', '${ids.exam}', 45, true),
      ('${ids.examDayTwo}', '${ids.upcomingExam}', 20, false);

    insert into public.exam_questions (day_id, marks) values
      ('${ids.examDay}', 10),
      ('${ids.examDay}', 20);
  `)
}

beforeAll(async () => {
  await db.exec(bootstrapSql)
  await db.exec(migrationSql)
})

beforeEach(async () => {
  await configureRequest(null, null)
  await seedFixtures()
})

afterAll(async () => {
  await db.close()
})

describe('exam email OTP verification', () => {
  it('creates challenges only for the owning student with a published hall ticket and an open exam', async () => {
    await expect(
      createChallenge({ applicationId: ids.otherApplication, codeHash: HASHES.first }),
    ).rejects.toThrow(/does not belong to this student/)

    await expect(
      createChallenge({ applicationId: ids.otherApplication, userId: ids.otherStudent, codeHash: HASHES.first }),
    ).rejects.toThrow(/Published hall ticket not found/)

    await expect(
      createChallenge({ codeHash: 'not-a-hash' }),
    ).rejects.toThrow(/Invalid verification code format/)

    await expect(
      createChallenge({ examId: ids.upcomingExam, codeHash: HASHES.first }),
    ).rejects.toThrow(/Exam is not published or available/)

    await expect(
      createChallenge({ examDayId: ids.examDayTwo, examId: ids.upcomingExam, codeHash: HASHES.first }),
    ).rejects.toThrow(/Exam day is not published or available/)

    const created = await createChallenge({ codeHash: HASHES.first })
    expect(created.challenge_id).toMatch(/^[0-9a-f-]{36}$/)

    const row = await db.query<{ attempts: number; max_attempts: number; verified_at: string | null }>(
      'select attempts, max_attempts, verified_at from public.exam_verification_challenges where id = $1',
      [created.challenge_id],
    )
    expect(row.rows[0]).toMatchObject({ attempts: 0, max_attempts: 5, verified_at: null })
  })

  it('enforces resend cooldown, invalidates earlier codes and caps sends per window', async () => {
    const first = await createChallenge({ codeHash: HASHES.first })

    await expect(createChallenge({ codeHash: HASHES.second })).rejects.toThrow(
      /Please wait before requesting another verification code/,
    )

    await backdateChallenges(2)
    const second = await createChallenge({ codeHash: HASHES.second })

    const firstRow = await db.query<{ invalidated_at: string | null }>(
      'select invalidated_at from public.exam_verification_challenges where id = $1',
      [first.challenge_id],
    )
    expect(firstRow.rows[0].invalidated_at).not.toBeNull()

    const secondRow = await db.query<{ invalidated_at: string | null }>(
      'select invalidated_at from public.exam_verification_challenges where id = $1',
      [second.challenge_id],
    )
    expect(secondRow.rows[0].invalidated_at).toBeNull()

    for (const hash of [HASHES.third, HASHES.fourth, HASHES.fifth]) {
      await backdateChallenges(2)
      await createChallenge({ codeHash: hash })
    }

    await backdateChallenges(2)
    await expect(createChallenge({ codeHash: HASHES.sixth })).rejects.toThrow(
      /Too many verification codes requested/,
    )
  })

  it('rejects wrong codes, caps attempts and makes a verification single-use', async () => {
    const challenge = await createChallenge({ codeHash: HASHES.first })

    const wrong = await verifyCode({ challengeId: challenge.challenge_id, codeHash: HASHES.second })
    expect(wrong).toEqual({ verified: false, reason: 'invalid_code' })

    const wrongOtherUser = await verifyCode({
      userId: ids.otherStudent,
      challengeId: challenge.challenge_id,
      codeHash: HASHES.first,
    })
    expect(wrongOtherUser).toEqual({ verified: false, reason: 'not_found' })

    const attempts = await db.query<{ attempts: number }>(
      'select attempts from public.exam_verification_challenges where id = $1',
      [challenge.challenge_id],
    )
    expect(attempts.rows[0].attempts).toBe(1)

    const verified = await verifyCode({ challengeId: challenge.challenge_id, codeHash: HASHES.first })
    expect(verified.verified).toBe(true)
    if (!verified.verified) return

    const verification = await db.query<{
      method: string
      auth_session_id: string
      consumed_at: string | null
      ttl_seconds: number
    }>(
      `select method,
              auth_session_id,
              consumed_at,
              extract(epoch from (expires_at - verified_at))::int as ttl_seconds
         from public.exam_identity_verifications
        where id = $1`,
      [verified.verification_id],
    )
    expect(verification.rows[0]).toMatchObject({
      method: 'email_otp',
      auth_session_id: 'sess-1',
      consumed_at: null,
      ttl_seconds: 120,
    })

    const replay = await verifyCode({ challengeId: challenge.challenge_id, codeHash: HASHES.first })
    expect(replay).toEqual({ verified: false, reason: 'expired' })
  })

  it('stops accepting the correct code once the attempt cap or expiry is reached', async () => {
    const capped = await createChallenge({ codeHash: HASHES.first })
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await verifyCode({ challengeId: capped.challenge_id, codeHash: HASHES.second })
      expect(result).toEqual({ verified: false, reason: 'invalid_code' })
    }
    const exhausted = await verifyCode({ challengeId: capped.challenge_id, codeHash: HASHES.first })
    expect(exhausted).toEqual({ verified: false, reason: 'attempts_exhausted' })

    await db.exec('delete from public.exam_verification_challenges')
    const expired = await createChallenge({ codeHash: HASHES.third })
    await db.query(
      `update public.exam_verification_challenges
          set created_at = now() - interval '20 minutes',
              expires_at = now() - interval '1 minute'
        where id = $1`,
      [expired.challenge_id],
    )
    const expiredResult = await verifyCode({ challengeId: expired.challenge_id, codeHash: HASHES.third })
    expect(expiredResult).toEqual({ verified: false, reason: 'expired' })

    await db.exec('delete from public.exam_verification_challenges')
    const superseded = await createChallenge({ codeHash: HASHES.fourth })
    await backdateChallenges(2)
    await createChallenge({ codeHash: HASHES.fifth })
    const supersededResult = await verifyCode({ challengeId: superseded.challenge_id, codeHash: HASHES.fourth })
    expect(supersededResult).toEqual({ verified: false, reason: 'expired' })
  })

  it('is callable only by the service role and hides both tables from clients', async () => {
    const privileges = await db.query<{
      anon_challenge: boolean
      authenticated_challenge: boolean
      service_challenge: boolean
      anon_verify: boolean
      authenticated_verify: boolean
      service_verify: boolean
      authenticated_reads: boolean
      authenticated_reads_verifications: boolean
    }>(`
      select has_function_privilege('anon', 'public.create_exam_verification_challenge(uuid, uuid, uuid, text, uuid)', 'EXECUTE') as anon_challenge,
             has_function_privilege('authenticated', 'public.create_exam_verification_challenge(uuid, uuid, uuid, text, uuid)', 'EXECUTE') as authenticated_challenge,
             has_function_privilege('service_role', 'public.create_exam_verification_challenge(uuid, uuid, uuid, text, uuid)', 'EXECUTE') as service_challenge,
             has_function_privilege('anon', 'public.verify_exam_verification(uuid, uuid, text, text)', 'EXECUTE') as anon_verify,
             has_function_privilege('authenticated', 'public.verify_exam_verification(uuid, uuid, text, text)', 'EXECUTE') as authenticated_verify,
             has_function_privilege('service_role', 'public.verify_exam_verification(uuid, uuid, text, text)', 'EXECUTE') as service_verify,
             has_table_privilege('authenticated', 'public.exam_verification_challenges', 'SELECT') as authenticated_reads,
             has_table_privilege('authenticated', 'public.exam_identity_verifications', 'SELECT') as authenticated_reads_verifications
    `)
    expect(privileges.rows[0]).toEqual({
      anon_challenge: false,
      authenticated_challenge: false,
      service_challenge: true,
      anon_verify: false,
      authenticated_verify: false,
      service_verify: true,
      authenticated_reads: false,
      authenticated_reads_verifications: false,
    })

    await configureRequest(ids.student, 'sess-1')
    await expect(
      asRole('authenticated', () =>
        db.query('select public.create_exam_verification_challenge($1::uuid, $2::uuid, $3::uuid, $4::text)', [
          ids.student,
          ids.application,
          ids.exam,
          HASHES.first,
        ]),
      ),
    ).rejects.toThrow(/permission denied/i)
  })

  it('blocks a new exam attempt until a session-bound verification is claimed', async () => {
    await expect(startExamAttempt({ sessionId: 'sess-1' })).rejects.toThrow(
      /Identity verification required before starting this exam/,
    )
    expect(await attemptsCount()).toBe(0)

    await verifyNewChallenge({ codeHash: HASHES.first, sessionId: 'sess-1' })

    await expect(startExamAttempt({ sessionId: 'sess-2' })).rejects.toThrow(
      /Identity verification required before starting this exam/,
    )
    expect(await attemptsCount()).toBe(0)

    const attempt = await startExamAttempt({ sessionId: 'sess-1' })
    expect(attempt.status).toBe('active')
    expect(await attemptsCount()).toBe(1)

    const claimed = await db.query<{ consumed_at: string | null; attempt_id: string | null }>(
      'select consumed_at, attempt_id from public.exam_identity_verifications',
    )
    expect(claimed.rows[0].consumed_at).not.toBeNull()
    expect(claimed.rows[0].attempt_id).toBe(attempt.attempt_id)

    const resumed = await startExamAttempt({ sessionId: 'sess-9' })
    expect(resumed.attempt_id).toBe(attempt.attempt_id)
    expect(await attemptsCount()).toBe(1)
  })

  it('rejects expired or cross-exam verifications and students without a session', async () => {
    await verifyNewChallenge({ codeHash: HASHES.first, sessionId: 'sess-1' })

    await db.exec(`
      update public.exam_identity_verifications
         set verified_at = now() - interval '10 minutes',
             expires_at = now() - interval '1 minute'
    `)

    await expect(startExamAttempt({ sessionId: 'sess-1' })).rejects.toThrow(
      /Identity verification required before starting this exam/,
    )
    expect(await attemptsCount()).toBe(0)

    await db.exec('delete from public.exam_identity_verifications')
    await db.exec('delete from public.exam_verification_challenges')
    await verifyNewChallenge({ codeHash: HASHES.second, sessionId: 'sess-1' })

    await expect(startExamAttempt({ sessionId: null })).rejects.toThrow(
      /Identity verification required before starting this exam/,
    )

    await expect(
      startExamAttempt({
        sessionId: 'sess-1',
        examId: ids.upcomingExam,
      }),
    ).rejects.toThrow(/Exam is not published or available/)

    await expect(
      startExamAttempt({
        sessionId: 'sess-1',
        applicationId: ids.otherApplication,
      }),
    ).rejects.toThrow(/Application does not belong to authenticated user/)
  })

  it('requires a day-scoped verification for exam day attempts', async () => {
    await verifyNewChallenge({ codeHash: HASHES.first, sessionId: 'sess-1' })

    await expect(startExamDayAttempt({ sessionId: 'sess-1' })).rejects.toThrow(
      /Identity verification required before starting this exam/,
    )
    expect(await attemptsCount()).toBe(0)

    await backdateChallenges(5)
    const dayChallenge = await createChallenge({
      codeHash: HASHES.second,
      examDayId: ids.examDay,
    })
    const dayVerified = await verifyCode({
      challengeId: dayChallenge.challenge_id,
      codeHash: HASHES.second,
      sessionId: 'sess-1',
    })
    expect(dayVerified.verified).toBe(true)

    const attempt = await startExamDayAttempt({ sessionId: 'sess-1' })
    expect(attempt.status).toBe('active')
    expect(await attemptsCount()).toBe(1)

    const row = await db.query<{ total_marks: number; attempt_id: string | null }>(
      `select ea.total_marks, v.attempt_id
         from public.exam_attempts ea
         left join public.exam_identity_verifications v on v.attempt_id = ea.id
        where ea.id = $1`,
      [attempt.attempt_id],
    )
    expect(row.rows[0]).toEqual({ total_marks: 30, attempt_id: attempt.attempt_id })

    const resumed = await startExamDayAttempt({ sessionId: 'sess-7' })
    expect(resumed.attempt_id).toBe(attempt.attempt_id)
    expect(await attemptsCount()).toBe(1)
  })
})
