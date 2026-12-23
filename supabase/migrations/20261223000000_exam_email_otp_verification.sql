-- Email OTP identity verification for exams.
-- A student must prove control of the account email before a new exam attempt
-- can be created by start_exam_attempt / start_exam_day_attempt. Resuming an
-- existing attempt stays possible without a fresh verification.
--
-- Only the service role (server actions) may create challenges and verify codes.
-- The plaintext code is never stored, never returned by any function and never
-- written to logs; the database only holds an HMAC-SHA-256 hash computed by the
-- server with EXAM_OTP_PEPPER.

create table if not exists public.exam_verification_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  application_id uuid not null references public.applications(id) on delete cascade,
  exam_id uuid not null references public.exams(id) on delete cascade,
  exam_day_id uuid references public.exam_days(id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  created_at timestamptz not null default now(),
  verified_at timestamptz,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  constraint exam_verification_challenges_code_hash_format check (code_hash ~ '^[0-9a-f]{64}$'),
  constraint exam_verification_challenges_attempts_check check (attempts >= 0 and attempts <= max_attempts),
  constraint exam_verification_challenges_max_attempts_check check (max_attempts between 1 and 10),
  constraint exam_verification_challenges_expiry_check check (expires_at > created_at)
);

create index if not exists exam_verification_challenges_user_exam_created_idx
  on public.exam_verification_challenges (user_id, exam_id, created_at desc);

create index if not exists exam_verification_challenges_application_idx
  on public.exam_verification_challenges (application_id);

create table if not exists public.exam_identity_verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  application_id uuid not null references public.applications(id) on delete cascade,
  exam_id uuid not null references public.exams(id) on delete cascade,
  exam_day_id uuid references public.exam_days(id) on delete cascade,
  challenge_id uuid not null references public.exam_verification_challenges(id) on delete cascade,
  method text not null default 'email_otp',
  auth_session_id text not null,
  verified_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  attempt_id uuid references public.exam_attempts(id) on delete set null,
  constraint exam_identity_verifications_method_check check (method = 'email_otp'),
  constraint exam_identity_verifications_session_check check (length(auth_session_id) between 1 and 200),
  constraint exam_identity_verifications_expiry_check check (expires_at > verified_at)
);

create unique index if not exists exam_identity_verifications_challenge_key
  on public.exam_identity_verifications (challenge_id);

create index if not exists exam_identity_verifications_open_idx
  on public.exam_identity_verifications (user_id, exam_id, exam_day_id)
  where consumed_at is null;

create index if not exists exam_identity_verifications_application_idx
  on public.exam_identity_verifications (application_id);

alter table public.exam_verification_challenges enable row level security;
alter table public.exam_identity_verifications enable row level security;

revoke all on public.exam_verification_challenges from public, anon, authenticated;
revoke all on public.exam_identity_verifications from public, anon, authenticated;

create or replace function public.create_exam_verification_challenge(
  p_user_id uuid,
  p_application_id uuid,
  p_exam_id uuid,
  p_code_hash text,
  p_exam_day_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_now timestamptz := now();
  v_expires_at timestamptz := v_now + interval '10 minutes';
  v_last_sent_at timestamptz;
  v_recent_count integer;
  v_challenge_id uuid;
begin
  if p_user_id is null or p_application_id is null or p_exam_id is null then
    raise exception 'Missing verification request details';
  end if;

  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid verification code format';
  end if;

  if not exists (
    select 1
    from public.applications a
    where a.id = p_application_id
      and a.user_id = p_user_id
  ) then
    raise exception 'Application does not belong to this student';
  end if;

  if not exists (
    select 1
    from public.hall_ticket_details htd
    where htd.application_id = p_application_id
      and htd.status = 'published'
  ) then
    raise exception 'Published hall ticket not found';
  end if;

  if p_exam_day_id is null then
    if not exists (
      select 1
      from public.exams e
      where e.id = p_exam_id
        and e.is_published = true
        and (e.starts_at is null or v_now >= e.starts_at)
        and (e.ends_at is null or v_now <= e.ends_at)
    ) then
      raise exception 'Exam is not published or available';
    end if;
  else
    if not exists (
      select 1
      from public.exam_days ed
      where ed.id = p_exam_day_id
        and ed.exam_id = p_exam_id
        and ed.is_published = true
    ) then
      raise exception 'Exam day is not published or available';
    end if;
  end if;

  perform pg_advisory_xact_lock(
    hashtext('exam_verification:' || p_user_id::text || ':' || p_exam_id::text)
  );

  select max(c.created_at)
    into v_last_sent_at
  from public.exam_verification_challenges c
  where c.user_id = p_user_id
    and c.exam_id = p_exam_id;

  if v_last_sent_at is not null and v_last_sent_at > v_now - interval '60 seconds' then
    raise exception 'Please wait before requesting another verification code';
  end if;

  select count(*)::integer
    into v_recent_count
  from public.exam_verification_challenges c
  where c.user_id = p_user_id
    and c.exam_id = p_exam_id
    and c.created_at > v_now - interval '15 minutes';

  if v_recent_count >= 5 then
    raise exception 'Too many verification codes requested. Try again later';
  end if;

  update public.exam_verification_challenges c
     set invalidated_at = v_now
   where c.user_id = p_user_id
     and c.exam_id = p_exam_id
     and c.exam_day_id is not distinct from p_exam_day_id
     and c.verified_at is null
     and c.consumed_at is null
     and c.invalidated_at is null
     and c.expires_at > v_now;

  insert into public.exam_verification_challenges (
    user_id,
    application_id,
    exam_id,
    exam_day_id,
    code_hash,
    expires_at,
    created_at
  ) values (
    p_user_id,
    p_application_id,
    p_exam_id,
    p_exam_day_id,
    p_code_hash,
    v_expires_at,
    v_now
  )
  returning id into v_challenge_id;

  return jsonb_build_object(
    'challenge_id', v_challenge_id,
    'expires_at', v_expires_at
  );
end;
$function$;

create or replace function public.verify_exam_verification(
  p_user_id uuid,
  p_challenge_id uuid,
  p_code_hash text,
  p_auth_session_id text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_now timestamptz := now();
  v_expires_at timestamptz := v_now + interval '2 minutes';
  v_challenge public.exam_verification_challenges%rowtype;
  v_verification_id uuid;
begin
  if p_user_id is null
     or p_challenge_id is null
     or p_code_hash is null
     or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_auth_session_id is null
     or length(p_auth_session_id) not between 1 and 200 then
    raise exception 'Verification request is incomplete';
  end if;

  select *
    into v_challenge
  from public.exam_verification_challenges c
  where c.id = p_challenge_id
  for update;

  if not found or v_challenge.user_id <> p_user_id then
    return jsonb_build_object('verified', false, 'reason', 'not_found');
  end if;

  if v_challenge.verified_at is not null
     or v_challenge.consumed_at is not null
     or v_challenge.invalidated_at is not null
     or v_challenge.expires_at <= v_now then
    return jsonb_build_object('verified', false, 'reason', 'expired');
  end if;

  if v_challenge.attempts >= v_challenge.max_attempts then
    return jsonb_build_object('verified', false, 'reason', 'attempts_exhausted');
  end if;

  if v_challenge.code_hash <> p_code_hash then
    update public.exam_verification_challenges c
       set attempts = c.attempts + 1
     where c.id = p_challenge_id;

    return jsonb_build_object('verified', false, 'reason', 'invalid_code');
  end if;

  update public.exam_verification_challenges c
     set attempts = c.attempts + 1,
         verified_at = v_now,
         consumed_at = v_now
   where c.id = p_challenge_id;

  insert into public.exam_identity_verifications (
    user_id,
    application_id,
    exam_id,
    exam_day_id,
    challenge_id,
    auth_session_id,
    verified_at,
    expires_at
  ) values (
    v_challenge.user_id,
    v_challenge.application_id,
    v_challenge.exam_id,
    v_challenge.exam_day_id,
    v_challenge.id,
    p_auth_session_id,
    v_now,
    v_expires_at
  )
  returning id into v_verification_id;

  return jsonb_build_object(
    'verified', true,
    'verification_id', v_verification_id,
    'expires_at', v_expires_at
  );
end;
$function$;

create or replace function public.claim_exam_identity_verification(
  p_user_id uuid,
  p_application_id uuid,
  p_exam_id uuid,
  p_exam_day_id uuid,
  p_auth_session_id text
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_verification_id uuid;
begin
  if p_user_id is null
     or p_application_id is null
     or p_exam_id is null
     or p_auth_session_id is null
     or length(p_auth_session_id) not between 1 and 200 then
    return null;
  end if;

  select v.id
    into v_verification_id
  from public.exam_identity_verifications v
  where v.user_id = p_user_id
    and v.application_id = p_application_id
    and v.exam_id = p_exam_id
    and v.exam_day_id is not distinct from p_exam_day_id
    and v.consumed_at is null
    and v.expires_at > now()
    and v.auth_session_id = p_auth_session_id
  order by v.verified_at desc
  limit 1
  for update;

  if v_verification_id is null then
    return null;
  end if;

  update public.exam_identity_verifications v
     set consumed_at = now()
   where v.id = v_verification_id;

  return v_verification_id;
end;
$function$;

revoke all on function public.create_exam_verification_challenge(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.verify_exam_verification(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.claim_exam_identity_verification(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;

grant execute on function public.create_exam_verification_challenge(uuid, uuid, uuid, text, uuid) to service_role;
grant execute on function public.verify_exam_verification(uuid, uuid, text, text) to service_role;

create or replace function public.start_exam_attempt(
  p_exam_id uuid,
  p_application_id uuid
)
returns table(attempt_id uuid, expires_at timestamp with time zone, status text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_user_id uuid := auth.uid();
  v_auth_session_id text := coalesce(nullif(auth.jwt() ->> 'session_id', ''), '');
  v_verification_id uuid;
  v_attempt public.exam_attempts%rowtype;
  v_total_marks integer;
begin
  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if not exists (select 1 from public.applications a where a.id = p_application_id and a.user_id = v_user_id) then
    raise exception 'Application does not belong to authenticated user';
  end if;

  if not exists (select 1 from public.hall_ticket_details htd where htd.application_id = p_application_id and htd.status = 'published') then
    raise exception 'Published hall ticket not found';
  end if;

  select e.total_marks into v_total_marks
  from public.exams e
  where e.id = p_exam_id
    and e.is_published = true
    and (e.starts_at is null or now() >= e.starts_at)
    and (e.ends_at is null or now() <= e.ends_at);

  if v_total_marks is null then
    raise exception 'Exam is not published or available';
  end if;

  select * into v_attempt
  from public.exam_attempts ea
  where ea.exam_id = p_exam_id
    and ea.application_id = p_application_id
    and ea.status in ('active', 'submitted')
  order by ea.started_at desc
  limit 1;

  if found then
    return query select v_attempt.id, v_attempt.expires_at, v_attempt.status;
    return;
  end if;

  v_verification_id := public.claim_exam_identity_verification(
    v_user_id,
    p_application_id,
    p_exam_id,
    null,
    v_auth_session_id
  );

  if v_verification_id is null then
    raise exception 'Identity verification required before starting this exam';
  end if;

  begin
    insert into public.exam_attempts (exam_id, application_id, user_id, started_at, expires_at, status, total_marks)
    select e.id, p_application_id, v_user_id, now(), now() + make_interval(mins => coalesce(e.duration_minutes, 60)), 'active', v_total_marks
    from public.exams e
    where e.id = p_exam_id
    returning * into v_attempt;
  exception when unique_violation then
    select * into v_attempt
    from public.exam_attempts ea
    where ea.exam_id = p_exam_id and ea.application_id = p_application_id
    order by ea.started_at desc
    limit 1;
  end;

  if v_attempt.id is null then
    raise exception 'Exam could not be started';
  end if;

  update public.exam_identity_verifications v
     set attempt_id = v_attempt.id
   where v.id = v_verification_id;

  return query select v_attempt.id, v_attempt.expires_at, v_attempt.status;
end;
$function$;

create or replace function public.start_exam_day_attempt(
  p_exam_day_id uuid,
  p_application_id uuid
)
returns table(attempt_id uuid, expires_at timestamp with time zone, status text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_user_id uuid := auth.uid();
  v_auth_session_id text := coalesce(nullif(auth.jwt() ->> 'session_id', ''), '');
  v_verification_id uuid;
  v_attempt public.exam_attempts%rowtype;
  v_total_marks integer;
  v_exam_id uuid;
begin
  if v_user_id is null then raise exception 'Not authenticated'; end if;
  if not exists (select 1 from public.applications as a where a.id = p_application_id and a.user_id = v_user_id) then raise exception 'Application does not belong to authenticated user'; end if;
  if not exists (select 1 from public.hall_ticket_details as htd where htd.application_id = p_application_id and htd.status = 'published') then raise exception 'Published hall ticket not found'; end if;

  select ed.exam_id, coalesce(sum(eq.marks), 0)::integer
    into v_exam_id, v_total_marks
  from public.exam_days as ed
  left join public.exam_questions as eq on eq.day_id = ed.id
  where ed.id = p_exam_day_id
    and ed.is_published = true
  group by ed.exam_id;

  if v_exam_id is null then raise exception 'Exam day is not published or available'; end if;

  select ea.*
    into v_attempt
  from public.exam_attempts as ea
  where ea.exam_day_id = p_exam_day_id
    and ea.application_id = p_application_id
    and ea.status in ('active', 'submitted')
  order by ea.started_at desc
  limit 1;

  if found then
    return query select v_attempt.id, v_attempt.expires_at, v_attempt.status::text;
    return;
  end if;

  v_verification_id := public.claim_exam_identity_verification(
    v_user_id,
    p_application_id,
    v_exam_id,
    p_exam_day_id,
    v_auth_session_id
  );

  if v_verification_id is null then
    raise exception 'Identity verification required before starting this exam';
  end if;

  begin
    insert into public.exam_attempts (exam_id, exam_day_id, application_id, user_id, started_at, expires_at, status, total_marks)
    select ed.exam_id, ed.id, p_application_id, v_user_id, now(), now() + make_interval(mins => coalesce(ed.duration_minutes, 60)), 'active', v_total_marks
    from public.exam_days as ed
    where ed.id = p_exam_day_id
    returning * into v_attempt;
  exception when unique_violation then
    select ea.* into v_attempt
    from public.exam_attempts as ea
    where ea.exam_day_id = p_exam_day_id
      and ea.application_id = p_application_id
    order by ea.started_at desc
    limit 1;
  end;

  if v_attempt.id is null then raise exception 'Exam day could not be started'; end if;

  update public.exam_identity_verifications v
     set attempt_id = v_attempt.id
   where v.id = v_verification_id;

  return query select v_attempt.id, v_attempt.expires_at, v_attempt.status::text;
end;
$function$;
