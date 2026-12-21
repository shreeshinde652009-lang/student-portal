alter table public.cap_registrations
  add column if not exists option_form_status text not null default 'draft',
  add column if not exists option_form_submitted_at timestamptz;

alter table public.cap_registrations
  drop constraint if exists cap_registrations_option_form_status_check,
  add constraint cap_registrations_option_form_status_check
    check (option_form_status in ('draft', 'submitted'));

alter table public.cap_registrations
  drop constraint if exists cap_registrations_option_form_submission_consistency_check,
  add constraint cap_registrations_option_form_submission_consistency_check
    check (
      (option_form_status = 'draft' and option_form_submitted_at is null)
      or (option_form_status = 'submitted' and option_form_submitted_at is not null)
    );

drop function if exists public.save_cap_options(uuid, uuid[]);

create or replace function public.save_cap_options(
  p_course_ids uuid[],
  p_mode text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_now timestamptz := now();
  v_uid uuid := (select auth.uid());
  v_mode text := lower(coalesce(p_mode, ''));
  v_registration public.cap_registrations%rowtype;
  v_module_enabled boolean;
  v_window text;
  v_count integer;
  v_valid_count integer;
  v_course_id uuid;
  v_rank integer := 0;
  v_status text;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if v_mode not in ('draft', 'final') then
    raise exception 'Invalid option form mode';
  end if;

  if p_course_ids is null or cardinality(p_course_ids) < 1 then
    raise exception 'Select at least one preference before saving';
  end if;

  if cardinality(p_course_ids) > 20 then
    raise exception 'A maximum of 20 course preferences is allowed';
  end if;

  if exists (
    select 1 from unnest(p_course_ids) as requested(course_id)
    where requested.course_id is null
  ) then
    raise exception 'Choose distinct active courses from approved colleges';
  end if;

  select count(*)::integer, count(distinct requested.course_id)::integer
    into v_count, v_valid_count
  from unnest(p_course_ids) as requested(course_id);

  if v_count <> v_valid_count then
    raise exception 'Duplicate course preferences are not allowed';
  end if;

  select r.*
    into v_registration
  from public.cap_registrations r
  join public.applications a on a.id = r.application_id
  where a.user_id = v_uid
    and a.course_name = 'Linux CS'
  order by a.created_at desc, r.created_at desc
  limit 1
  for update of r;

  if not found then
    raise exception 'Registration not found';
  end if;

  if v_registration.status = 'locked' then
    raise exception 'CAP registration is locked';
  end if;

  if v_registration.status <> 'submitted' then
    raise exception 'Only submitted registrations can edit options';
  end if;

  if v_registration.option_form_status = 'submitted' then
    raise exception 'Option Form has already been submitted and cannot be modified';
  end if;

  select case
    when ms.value = 'true'::jsonb then true
    when ms.value = 'false'::jsonb then false
    when jsonb_typeof(ms.value) = 'object' then coalesce((ms.value ->> 'enabled')::boolean, false)
    else false
  end
    into v_module_enabled
  from public.module_settings ms
  where ms.key = 'cap_registration_enabled';

  if coalesce(v_module_enabled, false) is not true then
    raise exception 'CAP registration is currently disabled';
  end if;

  select case
    when cs.option_form_opens_at is not null and v_now < cs.option_form_opens_at then 'not-open'
    when cs.option_form_closes_at is not null and v_now > cs.option_form_closes_at then 'closed'
    else 'open'
  end
    into v_window
  from public.cap_settings cs
  where cs.id = v_registration.cap_setting_id
    and cs.is_active = true;

  if not found then
    raise exception 'The CAP Option Form is not available for this CAP cycle';
  end if;

  if v_window = 'not-open' then
    raise exception 'The CAP Option Form has not opened yet';
  end if;

  if v_window = 'closed' then
    raise exception 'The CAP Option Form deadline has passed';
  end if;

  select count(distinct c.id)::integer
    into v_valid_count
  from unnest(p_course_ids) as requested(course_id)
  join public.courses c
    on c.id = requested.course_id
   and c.status = 'active'
  join public.colleges col
    on col.id = c.college_id
   and col.status = 'approved';

  if v_valid_count <> cardinality(p_course_ids) then
    raise exception 'Choose distinct active courses from approved colleges';
  end if;

  delete from public.cap_options
  where registration_id = v_registration.id;

  foreach v_course_id in array p_course_ids loop
    v_rank := v_rank + 1;
    insert into public.cap_options (registration_id, course_id, preference_rank)
    values (v_registration.id, v_course_id, v_rank);
  end loop;

  if v_mode = 'final' then
    v_status := 'submitted';

    update public.cap_registrations
       set option_form_status = 'submitted',
           option_form_submitted_at = v_now,
           updated_at = v_now
     where id = v_registration.id
       and status = 'submitted'
       and option_form_status = 'draft';

    if not found then
      raise exception 'Option Form has already been submitted and cannot be modified';
    end if;
  else
    v_status := 'draft';
  end if;

  return jsonb_build_object(
    'saved_count', v_rank,
    'option_form_status', v_status,
    'saved_at', v_now,
    'submitted_at', case when v_status = 'submitted' then v_now else null end
  );
end;
$function$;

revoke all on function public.save_cap_options(uuid[], text) from public;
revoke all on function public.save_cap_options(uuid[], text) from anon;
revoke all on function public.save_cap_options(uuid[], text) from authenticated;
grant execute on function public.save_cap_options(uuid[], text) to authenticated;
