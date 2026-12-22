'use client';

import { useMemo, useState, type ReactNode } from 'react';
import useSWR from 'swr';
import { AlertCircle, CheckCircle2, Download, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { createClient } from '@/lib/supabase';

type Cycle = { id: string; name: string; is_active: boolean; registration_opens_at: string | null; registration_closes_at: string | null; option_form_opens_at: string | null; option_form_closes_at: string | null; final_submission_deadline: string | null; registration_emergency_closed_at: string | null; registration_emergency_close_reason: string | null; option_form_emergency_closed_at: string | null; option_form_emergency_close_reason: string | null };
type Registration = { id: string; status: string; submitted_at: string | null; created_at: string; cap_setting_id: string; applications?: { application_number?: string; personal_data?: Record<string, unknown> } | null; cap_settings?: { name?: string } | null };
type CapDocument = { id: string; application_id: string; user_id: string; document_type: string; file_name: string; mime_type: string | null; file_size: number | null; storage_path: string | null; verification_status: string; reviewed_at: string | null; reviewer_note: string | null; created_at: string; applications?: { application_number?: string; personal_data?: Record<string, unknown> } | null };
type College = { id: string; name: string; code: string; address: string | null; district: string | null; status: string };
type Course = { id: string; college_id: string; name: string; code: string; duration_years: number; status: string; seat_capacity: number; colleges?: { name?: string; code?: string } | null };
type SeatIntake = { id: string; course_id: string; cap_setting_id: string; category: string; seats: number; courses?: { name?: string; code?: string; seat_capacity?: number } | null; cap_settings?: { name?: string } | null };
type Audit = { id: string; actor_id: string | null; actor_email?: string | null; actor_role?: string | null; table_name: string; record_id: string; action: string; before_state: Record<string, unknown> | null; after_state: Record<string, unknown> | null; created_at: string };
type CapData = { cycles: Cycle[]; registrations: Registration[]; documents: CapDocument[]; colleges: College[]; courses: Course[]; seats: SeatIntake[]; audit: Audit[]; capEnabled: boolean; optionFormEnabled: boolean };
type ModuleKey = 'registration' | 'option_form';
type Section = 'overview' | 'cycles' | 'registrations' | 'documents' | 'institutions' | 'intake' | 'audit';

const supabase = createClient();
const navItems: { id: Section; label: string }[] = [
  { id: 'overview', label: 'Overview' }, { id: 'cycles', label: 'Cycles & windows' },
  { id: 'registrations', label: 'Registrations' }, { id: 'documents', label: 'Documents' },
  { id: 'institutions', label: 'Colleges & courses' }, { id: 'intake', label: 'Seat intake' }, { id: 'audit', label: 'Audit trail' },
];
const fieldClass = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-md bg-[#092f52] px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50';
const secondaryClass = 'inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 disabled:opacity-50';
const emptyCycleDraft = { id: '', name: '', registrationOpen: '', registrationClose: '', optionsOpen: '', optionsClose: '', finalDeadline: '' };

function flagEnabled(value: unknown) {
  if (value === true || value === 'true') return true;
  return typeof value === 'object' && value !== null && 'enabled' in value && (value as { enabled?: unknown }).enabled === true;
}
function moduleLabel(module: ModuleKey) {
  return module === 'registration' ? 'CAP registration' : 'the Option Form';
}

async function loadCapData(): Promise<CapData> {
  const [cyclesRes, registrationsRes, documentsRes, collegesRes, coursesRes, seatsRes, auditRes, settingsRes] = await Promise.all([
    supabase.from('cap_settings').select('id,name,is_active,registration_opens_at,registration_closes_at,option_form_opens_at,option_form_closes_at,final_submission_deadline,registration_emergency_closed_at,registration_emergency_close_reason,option_form_emergency_closed_at,option_form_emergency_close_reason').order('created_at', { ascending: false }),
    supabase.from('cap_registrations').select('id,status,submitted_at,created_at,cap_setting_id,applications!inner(application_number,personal_data),cap_settings(name)').order('created_at', { ascending: false }),
    supabase.from('documents').select('id,application_id,user_id,document_type,file_name,mime_type,file_size,storage_path,verification_status,reviewed_at,reviewer_note,created_at,applications!inner(application_number,personal_data)').order('created_at', { ascending: false }),
    supabase.from('colleges').select('id,name,code,address,district,status').order('name'),
    supabase.from('courses').select('id,college_id,name,code,duration_years,status,seat_capacity,colleges(name,code)').order('name'),
    supabase.from('seat_intake').select('id,course_id,cap_setting_id,category,seats,courses(name,code,seat_capacity),cap_settings(name)').order('category'),
    supabase.from('cap_audit_log').select('id,actor_id,actor_email,actor_role,table_name,record_id,action,before_state,after_state,created_at').order('created_at', { ascending: false }).limit(40),
    supabase.from('module_settings').select('key,value').in('key', ['cap_registration_enabled', 'cap_option_form_enabled']),
  ]);
  const failure = [cyclesRes, registrationsRes, documentsRes, collegesRes, coursesRes, seatsRes, auditRes, settingsRes].find((result) => result.error);
  if (failure?.error) throw failure.error;
  const settings = (settingsRes.data ?? []) as { key: string; value: unknown }[];
  const settingValue = (key: string) => settings.find((row) => row.key === key)?.value;
  return {
    cycles: (cyclesRes.data ?? []) as Cycle[], registrations: (registrationsRes.data ?? []) as Registration[],
    documents: (documentsRes.data ?? []) as CapDocument[], colleges: (collegesRes.data ?? []) as College[],
    courses: (coursesRes.data ?? []) as Course[], seats: (seatsRes.data ?? []) as SeatIntake[],
    audit: (auditRes.data ?? []) as Audit[], capEnabled: flagEnabled(settingValue('cap_registration_enabled')),
    optionFormEnabled: flagEnabled(settingValue('cap_option_form_enabled')),
  };
}

function candidateName(data?: Record<string, unknown>) {
  return String(data?.fullName ?? data?.full_name ?? 'Candidate');
}
function localDateTime(value: string | null | undefined) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
function displayDate(value: string | null | undefined) {
  if (!value) return 'Not set';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}
function activeWindow(opens: string | null, closes: string | null) {
  const now = Date.now();
  return (!opens || new Date(opens).getTime() <= now) && (!closes || new Date(closes).getTime() >= now);
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1.5 text-sm font-medium text-slate-700"><span>{label}</span>{children}</label>;
}

export function CapManagementPanel() {
  const { data, error, isLoading, mutate } = useSWR<CapData, Error>('admin-cap-management', loadCapData);
  const [section, setSection] = useState<Section>('overview');
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [cycleDraft, setCycleDraft] = useState(emptyCycleDraft);
  const [collegeDraft, setCollegeDraft] = useState({ id: '', name: '', code: '', address: '', district: '', status: 'pending' });
  const [courseDraft, setCourseDraft] = useState({ id: '', college_id: '', name: '', code: '', duration_years: '3', status: 'active', seat_capacity: '0' });
  const [seatDraft, setSeatDraft] = useState({ id: '', course_id: '', cap_setting_id: '', category: '', seats: '0' });
  const [documentNotes, setDocumentNotes] = useState<Record<string, string>>({});
  const [emergencyTarget, setEmergencyTarget] = useState<ModuleKey | null>(null);
  const [emergencyReason, setEmergencyReason] = useState('');
  const [emergencyError, setEmergencyError] = useState('');

  const filteredRegistrations = useMemo(() => (data?.registrations ?? []).filter((registration) => {
    const text = `${candidateName(registration.applications?.personal_data)} ${registration.applications?.application_number ?? ''} ${registration.cap_settings?.name ?? ''}`.toLowerCase();
    return text.includes(search.toLowerCase()) && (statusFilter === 'all' || registration.status === statusFilter);
  }), [data?.registrations, search, statusFilter]);
  const filteredDocuments = useMemo(() => (data?.documents ?? []).filter((document) => {
    const text = `${candidateName(document.applications?.personal_data)} ${document.applications?.application_number ?? ''} ${document.document_type} ${document.file_name}`.toLowerCase();
    return text.includes(search.toLowerCase()) && (statusFilter === 'all' || document.verification_status === statusFilter);
  }), [data?.documents, search, statusFilter]);

  const run = async (action: () => Promise<void>, success: string) => {
    setWorking(true); setNotice('');
    try { await action(); await mutate(); setNotice(success); }
    catch (cause) { setNotice(cause instanceof Error ? cause.message : 'The requested action could not be completed.'); }
    finally { setWorking(false); }
  };

  const toggleModule = async (module: ModuleKey, enabled: boolean) => {
    if (!window.confirm(`${enabled ? 'Enable' : 'Disable'} ${moduleLabel(module)} for all students? This affects student submissions immediately.`)) return;
    await run(async () => {
      const { error: rpcError } = await supabase.rpc('admin_set_cap_module_enabled', { p_key: module === 'registration' ? 'cap_registration_enabled' : 'cap_option_form_enabled', p_enabled: enabled });
      if (rpcError) throw rpcError;
    }, `${module === 'registration' ? 'CAP registration' : 'The Option Form'} is now ${enabled ? 'enabled' : 'disabled'}.`);
  };

  const loadCycle = (cycle: Cycle) => setCycleDraft({
    id: cycle.id, name: cycle.name, registrationOpen: localDateTime(cycle.registration_opens_at),
    registrationClose: localDateTime(cycle.registration_closes_at), optionsOpen: localDateTime(cycle.option_form_opens_at), optionsClose: localDateTime(cycle.option_form_closes_at),
    finalDeadline: localDateTime(cycle.final_submission_deadline),
  });
  const cyclePayload = () => {
    const toIso = (value: string) => value ? new Date(value).toISOString() : null;
    const regOpen = toIso(cycleDraft.registrationOpen); const regClose = toIso(cycleDraft.registrationClose);
    const optOpen = toIso(cycleDraft.optionsOpen); const optClose = toIso(cycleDraft.optionsClose);
    const finalDeadline = toIso(cycleDraft.finalDeadline);
    if ((regOpen && regClose && new Date(regOpen) > new Date(regClose)) || (optOpen && optClose && new Date(optOpen) > new Date(optClose))) throw new Error('Each opening time must be before its closing time.');
    if (finalDeadline && regOpen && new Date(finalDeadline) < new Date(regOpen)) throw new Error('The final submission deadline cannot be before registration opens.');
    if (!cycleDraft.name.trim()) throw new Error('Enter a cycle name.');
    return { name: cycleDraft.name.trim(), registration_opens_at: regOpen, registration_closes_at: regClose, option_form_opens_at: optOpen, option_form_closes_at: optClose, final_submission_deadline: finalDeadline };
  };
  const saveCycle = async () => {
    if (cycleDraft.id && !window.confirm('Save changes to this CAP cycle? Updated windows and the final submission deadline apply to students immediately.')) return;
    await run(async () => {
      const payload = cyclePayload();
      const { error: rpcError } = await supabase.rpc('admin_save_cap_cycle', {
        p_id: cycleDraft.id || null,
        p_name: payload.name,
        p_registration_opens_at: payload.registration_opens_at,
        p_registration_closes_at: payload.registration_closes_at,
        p_option_form_opens_at: payload.option_form_opens_at,
        p_option_form_closes_at: payload.option_form_closes_at,
        p_final_submission_deadline: payload.final_submission_deadline,
      });
      if (rpcError) throw rpcError;
    }, 'CAP cycle settings saved.');
  };
  const openEmergencyClose = (module: ModuleKey) => { setEmergencyTarget(module); setEmergencyReason(''); setEmergencyError(''); };
  const closeEmergencyDialog = () => { if (working) return; setEmergencyTarget(null); setEmergencyReason(''); setEmergencyError(''); };
  const confirmEmergencyClose = async () => {
    if (!emergencyTarget) return;
    const activeCycle = data?.cycles.find((cycle) => cycle.is_active);
    if (!activeCycle) { setEmergencyError('Activate a CAP cycle before using emergency close.'); return; }
    const reason = emergencyReason.trim();
    if (reason.length < 3) { setEmergencyError('A mandatory reason of at least 3 characters is required.'); return; }
    if (reason.length > 500) { setEmergencyError('Keep the reason to 500 characters or fewer.'); return; }
    const targetModule = emergencyTarget;
    setWorking(true); setNotice('');
    try {
      const { error: rpcError } = await supabase.rpc('admin_emergency_close_cap_module', { p_cap_setting_id: activeCycle.id, p_module: targetModule, p_reason: reason });
      if (rpcError) throw rpcError;
      await mutate();
      setNotice(`${targetModule === 'registration' ? 'CAP registration' : 'The Option Form'} was emergency-closed. The reason is recorded in the CAP audit trail.`);
      setEmergencyTarget(null); setEmergencyReason(''); setEmergencyError('');
    } catch (cause) { setEmergencyError(cause instanceof Error ? cause.message : 'The emergency close could not be completed.'); }
    finally { setWorking(false); }
  };
  const liftEmergencyClose = async (module: ModuleKey) => {
    const activeCycle = data?.cycles.find((cycle) => cycle.is_active);
    if (!activeCycle) { setNotice('Activate a CAP cycle before lifting an emergency closure.'); return; }
    if (!window.confirm(`Lift the emergency closure on ${moduleLabel(module)}? The module switch and scheduled window will apply again.`)) return;
    await run(async () => {
      const { error: rpcError } = await supabase.rpc('admin_lift_cap_emergency_close', { p_cap_setting_id: activeCycle.id, p_module: module });
      if (rpcError) throw rpcError;
    }, `Emergency closure lifted for ${moduleLabel(module)}.`);
  };
  const setActiveCycle = async (cycle: Cycle) => {
    if (!window.confirm(`Make “${cycle.name}” the active CAP cycle? The current active cycle will be deactivated.`)) return;
    await run(async () => { const { error: rpcError } = await supabase.rpc('admin_set_active_cap_cycle', { p_cap_setting_id: cycle.id }); if (rpcError) throw rpcError; }, 'Active cycle updated.');
  };

  const reviewRegistration = async (registration: Registration, status: 'submitted' | 'locked') => {
    await run(async () => {
      const { error: rpcError } = await supabase.rpc('admin_review_cap_registration', { p_registration_id: registration.id, p_status: status });
      if (rpcError) throw rpcError;
    }, `Registration ${status === 'locked' ? 'locked' : 'reopened'}.`);
  };
  const reviewDocument = async (document: CapDocument, status: 'verified' | 'rejected' | 'pending') => {
    await run(async () => {
      const { error: rpcError } = await supabase.rpc('admin_review_cap_document', { p_document_id: document.id, p_status: status, p_note: documentNotes[document.id] ?? '' });
      if (rpcError) throw rpcError;
      setDocumentNotes((current) => ({ ...current, [document.id]: '' }));
    }, `Document marked ${status}.`);
  };
  const openDocument = async (document: CapDocument) => {
    if (!document.storage_path) { setNotice('No private storage path is attached to this document.'); return; }
    setWorking(true); setNotice('');
    const { data: signed, error: storageError } = await supabase.storage.from('documents').createSignedUrl(document.storage_path, 60);
    setWorking(false);
    if (storageError || !signed?.signedUrl) { setNotice(storageError?.message ?? 'Unable to create a secure document link.'); return; }
    window.open(signed.signedUrl, '_blank', 'noopener,noreferrer');
  };

  const saveCollege = async () => run(async () => {
    if (!collegeDraft.name.trim() || !collegeDraft.code.trim()) throw new Error('College name and code are required.');
    const payload = { name: collegeDraft.name.trim(), code: collegeDraft.code.trim().toUpperCase(), address: collegeDraft.address.trim() || null, district: collegeDraft.district.trim() || null, status: collegeDraft.status };
    const result = collegeDraft.id ? await supabase.from('colleges').update(payload).eq('id', collegeDraft.id) : await supabase.from('colleges').insert(payload);
    if (result.error) throw result.error;
    setCollegeDraft({ id: '', name: '', code: '', address: '', district: '', status: 'pending' });
  }, 'College saved.');
  const saveCourse = async () => run(async () => {
    if (!courseDraft.college_id || !courseDraft.name.trim() || !courseDraft.code.trim()) throw new Error('Select a college and enter the course name and code.');
    const capacity = Number(courseDraft.seat_capacity); const duration = Number(courseDraft.duration_years);
    if (!Number.isInteger(capacity) || capacity < 0 || !Number.isInteger(duration) || duration < 1) throw new Error('Capacity must be zero or more and duration must be a positive whole number.');
    const payload = { college_id: courseDraft.college_id, name: courseDraft.name.trim(), code: courseDraft.code.trim().toUpperCase(), duration_years: duration, status: courseDraft.status, seat_capacity: capacity };
    const result = courseDraft.id ? await supabase.from('courses').update(payload).eq('id', courseDraft.id) : await supabase.from('courses').insert(payload);
    if (result.error) throw result.error;
    setCourseDraft({ id: '', college_id: '', name: '', code: '', duration_years: '3', status: 'active', seat_capacity: '0' });
  }, 'Course saved.');
  const saveSeat = async () => run(async () => {
    const seats = Number(seatDraft.seats);
    if (!seatDraft.course_id || !seatDraft.cap_setting_id || !seatDraft.category.trim() || !Number.isInteger(seats) || seats < 0) throw new Error('Select a course and cycle, enter a category, and use a nonnegative whole-number seat count.');
    const course = data?.courses.find((item) => item.id === seatDraft.course_id);
    const alreadyAssigned = (data?.seats ?? []).filter((item) => item.course_id === seatDraft.course_id && item.cap_setting_id === seatDraft.cap_setting_id && item.id !== seatDraft.id).reduce((total, item) => total + item.seats, 0);
    if (alreadyAssigned + seats > (course?.seat_capacity ?? 0)) throw new Error(`This would exceed the course capacity (${course?.seat_capacity ?? 0}).`);
    const payload = { course_id: seatDraft.course_id, cap_setting_id: seatDraft.cap_setting_id, category: seatDraft.category.trim().toUpperCase(), seats };
    const result = seatDraft.id ? await supabase.from('seat_intake').update(payload).eq('id', seatDraft.id) : await supabase.from('seat_intake').upsert(payload, { onConflict: 'course_id,cap_setting_id,category' });
    if (result.error) throw result.error;
    setSeatDraft({ id: '', course_id: '', cap_setting_id: data?.cycles.find((cycle) => cycle.is_active)?.id ?? '', category: '', seats: '0' });
  }, 'Seat intake saved.');

  if (isLoading) return <p className="rounded-lg border border-slate-200 bg-white p-8 text-sm text-slate-500">Loading CAP management…</p>;
  if (error || !data) return <div role="alert" className="flex items-start gap-3 border border-red-200 bg-red-50 p-5 text-sm text-red-800"><AlertCircle size={18} /><div><p className="font-semibold">Unable to load CAP management data.</p><p className="mt-1">{error?.message ?? 'Refresh the section or check the database policies.'}</p><button className="mt-3 underline" onClick={() => void mutate()}>Try again</button></div></div>;

  const active = data.cycles.find((cycle) => cycle.is_active);
  const currentRegCount = data.registrations.filter((item) => item.status !== 'draft').length;
  const pendingDocs = data.documents.filter((item) => item.verification_status === 'pending').length;
  const courseOptions = data.courses.filter((course) => course.status === 'active');

  return <div className="grid gap-5">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div><p className="font-mono text-xs uppercase tracking-[0.18em] text-[#1769aa]">Admissions / CAP operations</p><h2 className="mt-1 text-3xl font-bold text-[#092f52]">CAP Management</h2><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">Manage cycles, student submissions, institutions and intake with database-validated controls.</p></div>
      <button className={secondaryClass} onClick={() => void mutate()}><RefreshCw size={16} aria-hidden="true" />Refresh</button>
    </header>
    {notice && <p role="status" className="border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">{notice}</p>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Metric label="Active cycle" value={active?.name ?? 'None'} detail={active ? `Registration ${activeWindow(active.registration_opens_at, active.registration_closes_at) ? 'in window' : 'closed'}` : 'Choose a cycle'} />
      <Metric label="Module switches" value={`Reg ${data.capEnabled ? 'ON' : 'OFF'} · Options ${data.optionFormEnabled ? 'ON' : 'OFF'}`} detail="Independent student-facing gates" />
      <Metric label="CAP registrations" value={String(currentRegCount)} detail={`${data.registrations.length} total records`} />
      <Metric label="Documents awaiting review" value={String(pendingDocs)} detail={`${data.documents.length} total documents`} />
    </div>
    <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3" role="tablist" aria-label="CAP management sections">
      {navItems.map((item) => <button key={item.id} role="tab" aria-selected={section === item.id} className={`rounded-full px-3 py-2 text-sm font-semibold ${section === item.id ? 'bg-[#092f52] text-white' : 'bg-white text-slate-600 hover:bg-slate-100'}`} onClick={() => { setSection(item.id); setSearch(''); setStatusFilter('all'); }}>{item.label}</button>)}
    </div>
    {section === 'overview' && <div className="grid gap-4 lg:grid-cols-2">
      <ModuleControlCard title="CAP registration" description="Independent switch for student CAP registration submissions. It does not change any cycle dates or the active cycle." enabled={data.capEnabled} emergencyClosedAt={active?.registration_emergency_closed_at ?? null} emergencyReason={active?.registration_emergency_close_reason ?? null} canUseEmergencyClose={Boolean(active)} working={working} onToggle={(enabled) => void toggleModule('registration', enabled)} onEmergencyClose={() => openEmergencyClose('registration')} onLift={() => void liftEmergencyClose('registration')} />
      <ModuleControlCard title="Option Form" description="Independent switch for the student Option Form (course preference entry and saving). It is separate from CAP registration and the cycle dates." enabled={data.optionFormEnabled} emergencyClosedAt={active?.option_form_emergency_closed_at ?? null} emergencyReason={active?.option_form_emergency_close_reason ?? null} canUseEmergencyClose={Boolean(active)} working={working} onToggle={(enabled) => void toggleModule('option_form', enabled)} onEmergencyClose={() => openEmergencyClose('option_form')} onLift={() => void liftEmergencyClose('option_form')} />
      <article className="border border-slate-200 bg-white p-5"><p className="text-xs uppercase tracking-wider text-slate-500">Current window</p><h3 className="mt-1 text-xl font-bold text-[#092f52]">{active?.name ?? 'No active cycle'}</h3><dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2"><WindowItem title="Registration" opens={active?.registration_opens_at ?? null} closes={active?.registration_closes_at ?? null} /><WindowItem title="Option entry" opens={active?.option_form_opens_at ?? null} closes={active?.option_form_closes_at ?? null} /><div><dt className="font-semibold text-slate-700">Final submission deadline</dt><dd className="mt-1 text-xs leading-5 text-slate-500">{displayDate(active?.final_submission_deadline ?? null)}</dd></div></dl><p className="mt-3 text-xs leading-5 text-slate-500">Scheduled opening and closing are enforced by the database from these windows. The final submission deadline closes both modules at that time.</p></article>
      <article className="border border-slate-200 bg-white p-5 lg:col-span-2"><h3 className="text-lg font-bold text-[#092f52]">Operational counts</h3><div className="mt-4 grid gap-4 text-sm sm:grid-cols-3"><div><p className="text-slate-500">Institutions</p><p className="mt-1 font-semibold">{data.colleges.length} colleges · {data.courses.length} courses</p></div><div><p className="text-slate-500">Seat intake records</p><p className="mt-1 font-semibold">{data.seats.length}</p></div><div><p className="text-slate-500">Audit events</p><p className="mt-1 font-semibold">{data.audit.length}</p></div></div></article>
    </div>}
    {section === 'cycles' && <div className="grid gap-5 xl:grid-cols-[1fr_1.2fr]">
      <section className="grid content-start gap-4 border border-slate-200 bg-white p-5"><div><p className="text-xs uppercase tracking-wider text-slate-500">Cycle setup</p><h3 className="mt-1 text-xl font-bold text-[#092f52]">{cycleDraft.id ? 'Edit cycle' : 'Create cycle'}</h3></div>
        <Field label="Cycle name"><input className={fieldClass} value={cycleDraft.name} onChange={(event) => setCycleDraft((current) => ({ ...current, name: event.target.value }))} placeholder="CAP 2027" maxLength={100} /></Field>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Registration opens"><input type="datetime-local" className={fieldClass} value={cycleDraft.registrationOpen} onChange={(event) => setCycleDraft((current) => ({ ...current, registrationOpen: event.target.value }))} /></Field><Field label="Registration closes"><input type="datetime-local" className={fieldClass} value={cycleDraft.registrationClose} onChange={(event) => setCycleDraft((current) => ({ ...current, registrationClose: event.target.value }))} /></Field><Field label="Option form opens"><input type="datetime-local" className={fieldClass} value={cycleDraft.optionsOpen} onChange={(event) => setCycleDraft((current) => ({ ...current, optionsOpen: event.target.value }))} /></Field><Field label="Option form closes"><input type="datetime-local" className={fieldClass} value={cycleDraft.optionsClose} onChange={(event) => setCycleDraft((current) => ({ ...current, optionsClose: event.target.value }))} /></Field></div>
        <Field label="Final submission deadline"><input type="datetime-local" className={fieldClass} value={cycleDraft.finalDeadline} onChange={(event) => setCycleDraft((current) => ({ ...current, finalDeadline: event.target.value }))} /></Field>
        <p className="text-xs leading-5 text-slate-500">Leave a boundary blank for no time limit. The cycle remains inactive until explicitly selected. The final submission deadline closes both CAP registration and the Option Form at that time even if a module window is still open.</p><div className="flex flex-wrap gap-2"><button className={buttonClass} disabled={working} onClick={() => void saveCycle()}><Save size={16} />Save cycle</button><button className={secondaryClass} onClick={() => setCycleDraft(emptyCycleDraft)}>Clear</button></div>
      </section>
      <section className="border border-slate-200 bg-white p-5"><h3 className="text-xl font-bold text-[#092f52]">Configured cycles</h3>{data.cycles.length === 0 ? <p className="mt-4 text-sm text-slate-500">No CAP cycles are configured.</p> : <div className="mt-4 grid gap-3">{data.cycles.map((cycle) => <article key={cycle.id} className="flex flex-wrap items-center justify-between gap-3 border border-slate-200 p-4"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h4 className="font-semibold">{cycle.name}</h4>{cycle.is_active && <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800">Active</span>}</div><p className="mt-1 text-xs text-slate-500">Registration: {displayDate(cycle.registration_opens_at)} → {displayDate(cycle.registration_closes_at)}</p><p className="mt-1 text-xs text-slate-500">Options: {displayDate(cycle.option_form_opens_at)} → {displayDate(cycle.option_form_closes_at)}</p><p className="mt-1 text-xs text-slate-500">Final submission deadline: {displayDate(cycle.final_submission_deadline)}</p>{(cycle.registration_emergency_closed_at || cycle.option_form_emergency_closed_at) && <p className="mt-1 text-xs font-semibold text-red-700">{cycle.registration_emergency_closed_at ? 'Registration emergency closed' : ''}{cycle.registration_emergency_closed_at && cycle.option_form_emergency_closed_at ? ' · ' : ''}{cycle.option_form_emergency_closed_at ? 'Option Form emergency closed' : ''}</p>}</div><div className="flex gap-2"><button className={secondaryClass} onClick={() => loadCycle(cycle)}>Edit</button>{!cycle.is_active && <button className={buttonClass} disabled={working} onClick={() => void setActiveCycle(cycle)}>Set active</button>}</div></article>)}</div>}</section>
    </div>}
    {section === 'registrations' && <section className="border border-slate-200 bg-white p-5"><div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-xs uppercase tracking-wider text-slate-500">Student queue</p><h3 className="mt-1 text-xl font-bold text-[#092f52]">Registration review</h3></div><QueueFilters search={search} onSearch={setSearch} status={statusFilter} onStatus={setStatusFilter} options={['all', 'submitted', 'locked', 'draft']} /></div>{filteredRegistrations.length === 0 ? <Empty text="No registrations match this search." /> : <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Candidate</th><th className="p-3">Application</th><th className="p-3">Cycle</th><th className="p-3">Status</th><th className="p-3">Submitted</th><th className="p-3">Action</th></tr></thead><tbody>{filteredRegistrations.map((registration) => <tr key={registration.id} className="border-t border-slate-100"><td className="p-3 font-semibold">{candidateName(registration.applications?.personal_data)}</td><td className="p-3 font-mono text-xs">{registration.applications?.application_number ?? '—'}</td><td className="p-3">{registration.cap_settings?.name ?? '—'}</td><td className="p-3"><Status value={registration.status} /></td><td className="p-3 text-xs text-slate-500">{displayDate(registration.submitted_at)}</td><td className="p-3">{registration.status === 'locked' ? <button className={secondaryClass} disabled={working} onClick={() => void reviewRegistration(registration, 'submitted')}>Reopen</button> : registration.status === 'submitted' ? <button className={secondaryClass} disabled={working} onClick={() => void reviewRegistration(registration, 'locked')}>Lock</button> : <span className="text-xs text-slate-500">Draft</span>}</td></tr>)}</tbody></table></div>}</section>}
    {section === 'documents' && <section className="border border-slate-200 bg-white p-5"><div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-xs uppercase tracking-wider text-slate-500">Private file review</p><h3 className="mt-1 text-xl font-bold text-[#092f52]">Document verification</h3></div><QueueFilters search={search} onSearch={setSearch} status={statusFilter} onStatus={setStatusFilter} options={['all', 'pending', 'verified', 'rejected']} /></div>{filteredDocuments.length === 0 ? <Empty text="No documents match this search." /> : <div className="mt-4 grid gap-3">{filteredDocuments.map((document) => <article key={document.id} className="grid gap-4 border border-slate-200 p-4 lg:grid-cols-[1fr_auto]"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h4 className="font-semibold capitalize">{document.document_type.replaceAll('_', ' ')}</h4><Status value={document.verification_status} /></div><p className="mt-1 text-sm">{candidateName(document.applications?.personal_data)} · <span className="font-mono text-xs">{document.applications?.application_number ?? '—'}</span></p><p className="mt-1 break-all text-xs text-slate-500">{document.file_name} · {document.file_size ? `${Math.ceil(document.file_size / 1024)} KB` : 'Size unavailable'} · {displayDate(document.created_at)}</p>{document.reviewer_note && <p className="mt-2 text-xs text-slate-600">Previous note: {document.reviewer_note}</p>}<textarea aria-label={`Review note for ${document.file_name}`} className={`${fieldClass} mt-3 min-h-20`} maxLength={500} placeholder="Optional review note (max 500 characters)" value={documentNotes[document.id] ?? ''} onChange={(event) => setDocumentNotes((current) => ({ ...current, [document.id]: event.target.value }))} /></div><div className="flex flex-wrap items-start gap-2 lg:flex-col"><button className={secondaryClass} disabled={working} onClick={() => void openDocument(document)}><Download size={16} />Secure preview</button><button className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={working} onClick={() => void reviewDocument(document, 'verified')}><CheckCircle2 size={15} className="mr-1 inline" />Verify</button><button className="rounded-md border border-red-300 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50" disabled={working} onClick={() => void reviewDocument(document, 'rejected')}>Reject</button></div></article>)}</div>}</section>}
    {section === 'institutions' && <div className="grid gap-5 xl:grid-cols-2">
      <section className="grid content-start gap-4 border border-slate-200 bg-white p-5"><div><p className="text-xs uppercase tracking-wider text-slate-500">Institution records</p><h3 className="mt-1 text-xl font-bold text-[#092f52]">{collegeDraft.id ? 'Edit college' : 'Add college'}</h3></div><div className="grid gap-3 sm:grid-cols-2"><Field label="College name"><input className={fieldClass} value={collegeDraft.name} maxLength={160} onChange={(event) => setCollegeDraft((current) => ({ ...current, name: event.target.value }))} /></Field><Field label="College code"><input className={fieldClass} value={collegeDraft.code} maxLength={30} onChange={(event) => setCollegeDraft((current) => ({ ...current, code: event.target.value }))} /></Field><Field label="District"><input className={fieldClass} value={collegeDraft.district} maxLength={100} onChange={(event) => setCollegeDraft((current) => ({ ...current, district: event.target.value }))} /></Field><Field label="Status"><select className={fieldClass} value={collegeDraft.status} onChange={(event) => setCollegeDraft((current) => ({ ...current, status: event.target.value }))}><option value="pending">Pending</option><option value="approved">Approved</option><option value="inactive">Inactive</option></select></Field></div><Field label="Address"><input className={fieldClass} value={collegeDraft.address} maxLength={300} onChange={(event) => setCollegeDraft((current) => ({ ...current, address: event.target.value }))} /></Field><button className={buttonClass} disabled={working} onClick={() => void saveCollege()}><Save size={16} />Save college</button>
        <div className="grid gap-2 border-t border-slate-200 pt-4">{data.colleges.length === 0 ? <Empty text="No colleges are configured." /> : data.colleges.map((college) => <button key={college.id} className="flex items-center justify-between gap-3 border border-slate-200 p-3 text-left hover:bg-slate-50" onClick={() => setCollegeDraft({ id: college.id, name: college.name, code: college.code, address: college.address ?? '', district: college.district ?? '', status: college.status })}><span><span className="block font-semibold">{college.name}</span><span className="text-xs text-slate-500">{college.code} · {college.district ?? 'District not set'}</span></span><Status value={college.status} /></button>)}</div>
      </section>
      <section className="grid content-start gap-4 border border-slate-200 bg-white p-5"><div><p className="text-xs uppercase tracking-wider text-slate-500">Course configuration</p><h3 className="mt-1 text-xl font-bold text-[#092f52]">{courseDraft.id ? 'Edit course' : 'Add course'}</h3></div><div className="grid gap-3 sm:grid-cols-2"><Field label="College"><select className={fieldClass} value={courseDraft.college_id} onChange={(event) => setCourseDraft((current) => ({ ...current, college_id: event.target.value }))}><option value="">Choose a college</option>{data.colleges.map((college) => <option key={college.id} value={college.id}>{college.name}</option>)}</select></Field><Field label="Course name"><input className={fieldClass} value={courseDraft.name} maxLength={160} onChange={(event) => setCourseDraft((current) => ({ ...current, name: event.target.value }))} /></Field><Field label="Course code"><input className={fieldClass} value={courseDraft.code} maxLength={30} onChange={(event) => setCourseDraft((current) => ({ ...current, code: event.target.value }))} /></Field><Field label="Duration (years)"><input className={fieldClass} type="number" min="1" max="10" step="1" value={courseDraft.duration_years} onChange={(event) => setCourseDraft((current) => ({ ...current, duration_years: event.target.value }))} /></Field><Field label="Seat capacity"><input className={fieldClass} type="number" min="0" step="1" value={courseDraft.seat_capacity} onChange={(event) => setCourseDraft((current) => ({ ...current, seat_capacity: event.target.value }))} /></Field><Field label="Status"><select className={fieldClass} value={courseDraft.status} onChange={(event) => setCourseDraft((current) => ({ ...current, status: event.target.value }))}><option value="active">Active</option><option value="inactive">Inactive</option></select></Field></div><p className="text-xs leading-5 text-slate-500">Seat capacity is the per-course, per-cycle maximum across all category allocations.</p><button className={buttonClass} disabled={working || data.colleges.length === 0} onClick={() => void saveCourse()}><Save size={16} />Save course</button>
        <div className="grid gap-2 border-t border-slate-200 pt-4">{data.courses.length === 0 ? <Empty text="No courses are configured." /> : data.courses.map((course) => <button key={course.id} className="flex items-center justify-between gap-3 border border-slate-200 p-3 text-left hover:bg-slate-50" onClick={() => setCourseDraft({ id: course.id, college_id: course.college_id, name: course.name, code: course.code, duration_years: String(course.duration_years), status: course.status, seat_capacity: String(course.seat_capacity) })}><span><span className="block font-semibold">{course.name} <span className="font-mono text-xs text-slate-500">{course.code}</span></span><span className="text-xs text-slate-500">{course.colleges?.name ?? 'College unavailable'} · Capacity {course.seat_capacity}</span></span><Status value={course.status} /></button>)}</div>
      </section>
    </div>}
    {section === 'intake' && <section className="grid gap-5 border border-slate-200 bg-white p-5"><div><p className="text-xs uppercase tracking-wider text-slate-500">Capacity management</p><h3 className="mt-1 text-xl font-bold text-[#092f52]">Category-wise seat intake</h3><p className="mt-2 text-sm text-slate-600">The database rejects allocations that exceed the selected course’s configured capacity for a cycle.</p></div><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Field label="Cycle"><select className={fieldClass} value={seatDraft.cap_setting_id} onChange={(event) => setSeatDraft((current) => ({ ...current, cap_setting_id: event.target.value }))}><option value="">Choose cycle</option>{data.cycles.map((cycle) => <option key={cycle.id} value={cycle.id}>{cycle.name}{cycle.is_active ? ' (active)' : ''}</option>)}</select></Field><Field label="Course"><select className={fieldClass} value={seatDraft.course_id} onChange={(event) => setSeatDraft((current) => ({ ...current, course_id: event.target.value }))}><option value="">Choose course</option>{courseOptions.map((course) => <option key={course.id} value={course.id}>{course.name} · {course.code}</option>)}</select></Field><Field label="Category"><input className={fieldClass} value={seatDraft.category} maxLength={40} placeholder="OPEN, SC, OBC…" onChange={(event) => setSeatDraft((current) => ({ ...current, category: event.target.value }))} /></Field><Field label="Seats"><input className={fieldClass} type="number" min="0" step="1" value={seatDraft.seats} onChange={(event) => setSeatDraft((current) => ({ ...current, seats: event.target.value }))} /></Field></div><div className="flex flex-wrap gap-2"><button className={buttonClass} disabled={working || data.cycles.length === 0 || courseOptions.length === 0} onClick={() => void saveSeat()}><Save size={16} />{seatDraft.id ? 'Update intake' : 'Save intake'}</button>{seatDraft.id && <button className={secondaryClass} onClick={() => setSeatDraft({ id: '', course_id: '', cap_setting_id: active?.id ?? '', category: '', seats: '0' })}>Cancel edit</button>}</div>
      {data.seats.length === 0 ? <Empty text="No seat-intake records are configured." /> : <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Course</th><th className="p-3">Cycle</th><th className="p-3">Category</th><th className="p-3">Seats</th><th className="p-3">Course capacity</th><th className="p-3">Action</th></tr></thead><tbody>{data.seats.map((seat) => <tr key={seat.id} className="border-t border-slate-100"><td className="p-3">{seat.courses?.name ?? 'Course'}</td><td className="p-3">{seat.cap_settings?.name ?? 'Cycle'}</td><td className="p-3 font-semibold">{seat.category}</td><td className="p-3">{seat.seats}</td><td className="p-3">{seat.courses?.seat_capacity ?? '—'}</td><td className="p-3"><button className="text-[#1769aa] font-semibold hover:underline" onClick={() => setSeatDraft({ id: seat.id, course_id: seat.course_id, cap_setting_id: seat.cap_setting_id, category: seat.category, seats: String(seat.seats) })}>Edit</button></td></tr>)}</tbody></table></div>}
    </section>}
    {section === 'audit' && <section className="border border-slate-200 bg-white p-5"><div className="flex items-center gap-3"><ShieldCheck className="text-[#1769aa]" size={20} /><div><p className="text-xs uppercase tracking-wider text-slate-500">Privileged activity</p><h3 className="text-xl font-bold text-[#092f52]">CAP audit trail</h3></div></div>{data.audit.length === 0 ? <Empty text="No CAP changes have been recorded." /> : <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Time</th><th className="p-3">Actor</th><th className="p-3">Action</th><th className="p-3">Record type</th><th className="p-3">Change</th></tr></thead><tbody>{data.audit.map((entry) => <tr key={entry.id} className="border-t border-slate-100"><td className="p-3 text-xs">{displayDate(entry.created_at)}</td><td className="p-3 text-xs"><span className="block font-mono">{entry.actor_id ?? 'System'}</span>{(entry.actor_email || entry.actor_role) && <span className="mt-0.5 block text-slate-500">{[entry.actor_email, entry.actor_role].filter(Boolean).join(' · ')}</span>}</td><td className="p-3"><Status value={entry.action.toLowerCase()} /></td><td className="p-3">{entry.table_name.replaceAll('_', ' ')}</td><td className="max-w-lg p-3 text-xs text-slate-600"><span className="font-mono">{entry.record_id}</span><pre className="mt-1 whitespace-pre-wrap break-words font-sans">{JSON.stringify({ before: entry.before_state, after: entry.after_state })}</pre></td></tr>)}</tbody></table></div>}</section>}
    {emergencyTarget && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="cap-emergency-close-title" className="w-full max-w-md border border-slate-200 bg-white p-5 shadow-xl">
        <h3 id="cap-emergency-close-title" className="text-lg font-bold text-[#092f52]">Emergency close {moduleLabel(emergencyTarget)}</h3>
        <p className="mt-2 text-sm leading-6 text-slate-600">This immediately stops student submissions for {active?.name ?? 'the active cycle'}, regardless of the scheduled window. The closure and its reason are recorded in the CAP audit trail.</p>
        <label htmlFor="cap-emergency-close-reason" className="mt-4 grid gap-1.5 text-sm font-medium text-slate-700"><span>Mandatory reason</span><textarea id="cap-emergency-close-reason" className={`${fieldClass} min-h-24`} maxLength={500} value={emergencyReason} disabled={working} onChange={(event) => { setEmergencyReason(event.target.value); setEmergencyError(''); }} placeholder="Why is this module being closed early?" /></label>
        {emergencyError && <p role="alert" className="mt-2 text-sm font-semibold text-red-700">{emergencyError}</p>}
        <div className="mt-4 flex justify-end gap-2"><button type="button" className={secondaryClass} disabled={working} onClick={closeEmergencyDialog}>Cancel</button><button type="button" className="inline-flex items-center justify-center gap-2 rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50" disabled={working} onClick={() => void confirmEmergencyClose()}>Confirm emergency close</button></div>
      </div>
    </div>}
  </div>;
}

function ModuleControlCard({ title, description, enabled, emergencyClosedAt, emergencyReason, canUseEmergencyClose, working, onToggle, onEmergencyClose, onLift }: { title: string; description: string; enabled: boolean; emergencyClosedAt: string | null; emergencyReason: string | null; canUseEmergencyClose: boolean; working: boolean; onToggle: (enabled: boolean) => void; onEmergencyClose: () => void; onLift: () => void }) {
  const closed = Boolean(emergencyClosedAt);
  return <article className="border border-slate-200 bg-white p-5">
    <div className="flex items-center justify-between gap-3"><div><p className="text-xs uppercase tracking-wider text-slate-500">Module switch</p><h3 className="mt-1 text-xl font-bold text-[#092f52]">{title}</h3></div><label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={enabled} disabled={working} onChange={(event) => onToggle(event.target.checked)} aria-label={`Enable ${title}`} />{enabled ? 'ON' : 'OFF'}</label></div>
    <p className="mt-3 text-sm leading-6 text-slate-600">{description}</p>
    {closed && <div role="status" className="mt-3 border border-red-200 bg-red-50 p-3 text-sm text-red-800"><p className="font-semibold">Emergency closed {displayDate(emergencyClosedAt)}</p><p className="mt-1">Reason: {emergencyReason || 'Not recorded'}</p></div>}
    <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-200 pt-4"><button type="button" className={secondaryClass} disabled={working || !canUseEmergencyClose || closed} onClick={onEmergencyClose}>Emergency close</button>{closed && <button type="button" className={secondaryClass} disabled={working || !canUseEmergencyClose} onClick={onLift}>Lift emergency closure</button>}{!canUseEmergencyClose && <p className="self-center text-xs text-slate-500">Activate a CAP cycle to use emergency close.</p>}</div>
  </article>;
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <article className="border border-slate-200 bg-white p-4"><p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</p><p className="mt-2 truncate text-xl font-bold text-[#092f52]">{value}</p><p className="mt-1 text-xs text-slate-500">{detail}</p></article>;
}
function WindowItem({ title, opens, closes }: { title: string; opens: string | null; closes: string | null }) {
  return <div><dt className="font-semibold text-slate-700">{title}</dt><dd className="mt-1 text-xs leading-5 text-slate-500">{displayDate(opens)} → {displayDate(closes)}</dd></div>;
}
function Status({ value }: { value: string }) {
  const tone = value === 'verified' || value === 'approved' || value === 'active' || value === 'insert' ? 'bg-emerald-50 text-emerald-800' : value === 'rejected' || value === 'inactive' || value === 'locked' || value === 'delete' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800';
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${tone}`}>{value.replaceAll('_', ' ')}</span>;
}
function Empty({ text }: { text: string }) {
  return <p className="border-t border-dashed border-slate-200 py-6 text-center text-sm text-slate-500">{text}</p>;
}
function QueueFilters({ search, onSearch, status, onStatus, options }: { search: string; onSearch: (value: string) => void; status: string; onStatus: (value: string) => void; options: string[] }) {
  return <div className="flex flex-wrap gap-2"><label className="sr-only" htmlFor="cap-queue-search">Search CAP records</label><input id="cap-queue-search" className="rounded-md border border-slate-300 px-3 py-2 text-sm" placeholder="Search name, application, file" value={search} onChange={(event) => onSearch(event.target.value)} /><label className="sr-only" htmlFor="cap-queue-status">Filter by status</label><select id="cap-queue-status" className="rounded-md border border-slate-300 px-3 py-2 text-sm" value={status} onChange={(event) => onStatus(event.target.value)}>{options.map((option) => <option key={option} value={option}>{option === 'all' ? 'All statuses' : option.replaceAll('_', ' ')}</option>)}</select></div>;
}
