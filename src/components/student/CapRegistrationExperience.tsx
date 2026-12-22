'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowDown, ArrowLeft, ArrowUp, FileText, LoaderCircle, Upload } from 'lucide-react';
import { createClient } from '@/lib/supabase';

type Cycle = { id: string; name: string; is_active: boolean; registration_opens_at: string | null; registration_closes_at: string | null; option_form_opens_at: string | null; option_form_closes_at: string | null; final_submission_deadline: string | null; registration_emergency_closed_at: string | null; registration_emergency_close_reason: string | null; option_form_emergency_closed_at: string | null; option_form_emergency_close_reason: string | null };
type Application = { id: string; application_number: string | null; status: string; course_name: string | null; exam_group: string | null; personal_data: Record<string, unknown>; academic_data: Record<string, unknown> };
type Registration = { id: string; status: string; submitted_at: string | null; cap_setting_id: string; created_at: string };
type Preference = { id: string; course_id: string; preference_rank: number; courses?: { name: string; code: string; duration_years: number; colleges?: { name: string; code: string } | null } | null };
type Course = { id: string; name: string; code: string; duration_years: number; college_id: string; colleges?: { name: string; code: string } | null };
type DocumentRecord = { id: string; document_type: string; file_name: string; file_size: number | null; verification_status: string; created_at: string };
type PageData = { authenticated: boolean; userId: string | null; enabled: boolean; optionFormEnabled: boolean; cycle: Cycle | null; application: Application | null; registration: Registration | null; preferences: Preference[]; courses: Course[]; documents: DocumentRecord[] };

const supabase = createClient();
const fieldClass = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-md bg-[#092f52] px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50';
const allowedMimeTypes = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const maxFileBytes = 10 * 1024 * 1024;

function isEnabled(value: unknown) {
  if (value === true || value === 'true') return true;
  return typeof value === 'object' && value !== null && 'enabled' in value && (value as { enabled?: unknown }).enabled === true;
}
function windowOpen(opens: string | null | undefined, closes: string | null | undefined) {
  const now = Date.now();
  return (!opens || new Date(opens).getTime() <= now) && (!closes || new Date(closes).getTime() >= now);
}
function deadlinePassed(deadline: string | null | undefined) {
  return Boolean(deadline && new Date(deadline).getTime() < Date.now());
}
function formatDate(value: string | null | undefined) {
  if (!value) return 'Not set';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}
function getRecordName(data: Record<string, unknown> | null | undefined) {
  return String(data?.fullName ?? data?.full_name ?? 'Student');
}

async function loadPageData(): Promise<PageData> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  const user = auth.user;
  if (!user) return { authenticated: false, userId: null, enabled: false, optionFormEnabled: false, cycle: null, application: null, registration: null, preferences: [], courses: [], documents: [] };
  const [settingsRes, cycleRes, applicationRes, coursesRes] = await Promise.all([
    supabase.from('module_settings').select('key,value').in('key', ['cap_registration_enabled', 'cap_option_form_enabled']),
    supabase.from('cap_settings').select('id,name,is_active,registration_opens_at,registration_closes_at,option_form_opens_at,option_form_closes_at,final_submission_deadline,registration_emergency_closed_at,registration_emergency_close_reason,option_form_emergency_closed_at,option_form_emergency_close_reason').eq('is_active', true).maybeSingle(),
    supabase.from('applications').select('id,application_number,status,course_name,exam_group,personal_data,academic_data').eq('user_id', user.id).maybeSingle(),
    supabase.from('courses').select('id,name,code,duration_years,college_id,colleges(name,code)').eq('status', 'active').order('name'),
  ]);
  const firstError = [settingsRes, cycleRes, applicationRes, coursesRes].find((result) => result.error);
  if (firstError?.error) throw firstError.error;
  const application = (applicationRes.data ?? null) as Application | null;
  const cycle = (cycleRes.data ?? null) as Cycle | null;
  let registration: Registration | null = null;
  let preferences: Preference[] = [];
  let documents: DocumentRecord[] = [];
  if (application) {
    const [registrationRes, documentsRes] = await Promise.all([
      supabase.from('cap_registrations').select('id,status,submitted_at,cap_setting_id,created_at').eq('application_id', application.id).maybeSingle(),
      supabase.from('documents').select('id,document_type,file_name,file_size,verification_status,created_at').eq('application_id', application.id).eq('user_id', user.id).order('created_at', { ascending: false }),
    ]);
    if (registrationRes.error) throw registrationRes.error;
    if (documentsRes.error) throw documentsRes.error;
    registration = (registrationRes.data ?? null) as Registration | null;
    documents = (documentsRes.data ?? []) as DocumentRecord[];
    if (registration) {
      const { data, error } = await supabase.from('cap_options').select('id,course_id,preference_rank,courses(name,code,duration_years,colleges(name,code))').eq('registration_id', registration.id).order('preference_rank');
      if (error) throw error;
      preferences = (data ?? []) as Preference[];
    }
  }
  const settings = (settingsRes.data ?? []) as { key: string; value: unknown }[];
  const settingValue = (key: string) => settings.find((row) => row.key === key)?.value;
  return { authenticated: true, userId: user.id, enabled: isEnabled(settingValue('cap_registration_enabled')), optionFormEnabled: isEnabled(settingValue('cap_option_form_enabled')), cycle, application, registration, preferences, courses: (coursesRes.data ?? []) as Course[], documents };
}

export function CapRegistrationExperience() {
  const router = useRouter();
  const { data, error, isLoading, mutate } = useSWR<PageData, Error>('student-cap-registration', loadPageData);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const [selectedCourses, setSelectedCourses] = useState<string[]>([]);
  const preferenceRegistrationId = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [documentType, setDocumentType] = useState('domicile');
  const currentCycle = data?.cycle;
  const registrationEmergencyClosed = Boolean(currentCycle?.registration_emergency_closed_at);
  const optionFormEmergencyClosed = Boolean(currentCycle?.option_form_emergency_closed_at);
  const finalDeadlinePassed = deadlinePassed(currentCycle?.final_submission_deadline);
  const registrationOpen = Boolean(data?.enabled && currentCycle && !registrationEmergencyClosed && !finalDeadlinePassed && windowOpen(currentCycle.registration_opens_at, currentCycle.registration_closes_at));
  const optionsOpen = Boolean(data?.optionFormEnabled && currentCycle && !optionFormEmergencyClosed && !finalDeadlinePassed && windowOpen(currentCycle.option_form_opens_at, currentCycle.option_form_closes_at));
  const canRegister = Boolean(registrationOpen && data?.application && (!data.registration || data.registration.status === 'draft'));
  const canEditOptions = Boolean(optionsOpen && data?.registration?.status === 'submitted' && data.registration.cap_setting_id === currentCycle?.id);
  const registrationClosedReason = registrationEmergencyClosed ? `Registration was closed by the CET Cell: ${currentCycle?.registration_emergency_close_reason ?? 'No reason recorded.'}` : finalDeadlinePassed ? 'The final submission deadline has passed.' : 'Registration is outside the active window.';
  const optionFormClosedReason = !data?.optionFormEnabled ? 'The option-entry form is switched off by the CET Cell.' : optionFormEmergencyClosed ? `The option-entry form was closed by the CET Cell: ${currentCycle?.option_form_emergency_close_reason ?? 'No reason recorded.'}` : finalDeadlinePassed ? 'The final submission deadline has passed.' : 'The option-entry form is currently closed.';
  const availableCourses = useMemo(() => data?.courses ?? [], [data?.courses]);

  useEffect(() => {
    if (data && !data.authenticated) router.replace('/student/login');
  }, [data, router]);
  useEffect(() => {
    if (!data?.registration || preferenceRegistrationId.current === data.registration.id) return;
    preferenceRegistrationId.current = data.registration.id;
    setSelectedCourses([...data.preferences].sort((a, b) => a.preference_rank - b.preference_rank).map((preference) => preference.course_id));
  }, [data?.registration, data?.preferences]);

  const doAction = async (action: () => Promise<void>, success: string) => {
    setWorking(true); setNotice('');
    try { await action(); await mutate(); setNotice(success); }
    catch (cause) { setNotice(cause instanceof Error ? cause.message : 'The request could not be completed.'); }
    finally { setWorking(false); }
  };

  const submitRegistration = async () => {
    if (!data?.application || !currentCycle) return;
    await doAction(async () => {
      const { error: rpcError } = await supabase.rpc('submit_cap_registration', { p_application_id: data.application!.id, p_cap_setting_id: currentCycle.id });
      if (rpcError) throw rpcError;
    }, 'CAP registration submitted.');
  };
  const toggleCourse = (courseId: string) => {
    setSelectedCourses((current) => {
      if (current.includes(courseId)) return current.filter((id) => id !== courseId);
      if (current.length >= 20) { setNotice('You can select up to 20 course preferences.'); return current; }
      return [...current, courseId];
    });
  };
  const moveCourse = (index: number, direction: -1 | 1) => setSelectedCourses((current) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= current.length) return current;
    const next = [...current]; [next[index], next[nextIndex]] = [next[nextIndex], next[index]]; return next;
  });
  const savePreferences = async () => {
    if (!data?.registration) return;
    await doAction(async () => {
      const { error: rpcError } = await supabase.rpc('save_cap_options', { p_registration_id: data.registration!.id, p_course_ids: selectedCourses });
      if (rpcError) throw rpcError;
    }, 'Course preferences saved in the selected order.');
  };
  const uploadDocument = async (file?: File) => {
    if (!file || !data?.application || !data.userId) return;
    if (!allowedMimeTypes.has(file.type)) { setNotice('Upload a PDF, JPEG or PNG document.'); return; }
    if (file.size > maxFileBytes) { setNotice('Each file must be 10 MB or smaller.'); return; }
    await doAction(async () => {
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120);
      const storagePath = `${data.userId}/${data.application!.id}/cap/${crypto.randomUUID()}-${safeName}`;
      const { error: uploadError } = await supabase.storage.from('documents').upload(storagePath, file, { contentType: file.type, upsert: false });
      if (uploadError) throw uploadError;
      const { error: insertError } = await supabase.from('documents').insert({
        application_id: data.application!.id, user_id: data.userId!, document_type: documentType,
        file_name: file.name.slice(0, 255), mime_type: file.type, file_size: file.size,
        storage_path: storagePath, verification_status: 'pending',
      });
      if (insertError) {
        await supabase.storage.from('documents').remove([storagePath]);
        throw insertError;
      }
      if (fileRef.current) fileRef.current.value = '';
    }, 'Document uploaded securely for verification.');
  };

  if (isLoading || (!data && !error)) return <main className="flex min-h-[60vh] items-center justify-center gap-3 text-sm text-slate-600"><LoaderCircle className="animate-spin" size={18} aria-hidden="true" />Loading CAP registration…</main>;
  if (data && !data.authenticated) return <main className="flex min-h-[60vh] items-center justify-center text-sm text-slate-600">Redirecting to sign in…</main>;

  return <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900">
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <header className="border-b border-slate-300 pb-5"><Link href="/student/dashboard" className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-[#1769aa] hover:underline"><ArrowLeft size={16} aria-hidden="true" />Back to dashboard</Link><p className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#1769aa]">Maharashtra CET Cell / Student Portal</p><h1 className="mt-2 font-serif text-3xl font-bold tracking-tight">CAP Registration</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">Review your application, submit to the active admission cycle, upload supporting documents and order your course preferences.</p></header>
      {error && <div role="alert" className="flex items-start gap-3 border border-red-200 bg-red-50 p-4 text-sm text-red-800"><AlertCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" /><p>We couldn&apos;t load CAP data. {error.message}</p></div>}
      {notice && <p role="status" className="border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">{notice}</p>}
      {!data?.enabled && <section role="status" className="border border-slate-300 bg-white p-6"><h2 className="font-serif text-xl font-bold">CAP registration is currently unavailable</h2><p className="mt-2 text-sm leading-6 text-slate-600">The CET Cell has not enabled student submissions. Existing records remain visible below.</p></section>}
      {!data?.cycle && <section className="border border-slate-300 bg-white p-6"><h2 className="font-serif text-xl font-bold">No active CAP cycle</h2><p className="mt-2 text-sm text-slate-600">A cycle will appear here when the CET Cell activates it.</p></section>}
      {data?.cycle && <section className="border border-slate-300 bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="font-mono text-xs uppercase tracking-wider text-[#1769aa]">Active admission cycle</p><h2 className="mt-1 font-serif text-2xl font-bold">{currentCycle?.name}</h2></div><span className={`rounded-full px-3 py-1.5 text-xs font-bold ${data.enabled || data.optionFormEnabled ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>{data.enabled ? 'Registration ON' : 'Registration OFF'} · {data.optionFormEnabled ? 'Option Form ON' : 'Option Form OFF'}</span></div><div className="mt-5 grid gap-4 border-t border-slate-200 pt-4 sm:grid-cols-2"><Window label="Registration window" opens={currentCycle?.registration_opens_at ?? null} closes={currentCycle?.registration_closes_at ?? null} /><Window label="Option-entry window" opens={currentCycle?.option_form_opens_at ?? null} closes={currentCycle?.option_form_closes_at ?? null} /><div><h3 className="text-sm font-semibold">Final submission deadline</h3><p className="mt-1 text-xs leading-5 text-slate-500">{formatDate(currentCycle?.final_submission_deadline ?? null)}</p>{finalDeadlinePassed && <p className="mt-1 text-xs font-semibold text-red-700">Deadline passed</p>}</div></div></section>}
      {data?.application ? <section className="border border-slate-300 bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="font-mono text-xs uppercase tracking-wider text-[#1769aa]">Application on file</p><h2 className="mt-1 font-serif text-xl font-bold">{getRecordName(data.application.personal_data)}</h2><p className="mt-1 text-sm text-slate-600">Application {data.application.application_number ?? 'number not assigned'} · {data.application.status}</p></div>{data.registration && <span className="rounded-full border border-slate-300 px-3 py-1.5 text-xs font-semibold capitalize">CAP {data.registration.status}</span>}</div><dl className="mt-4 grid gap-3 border-t border-slate-200 pt-4 text-sm sm:grid-cols-3"><div><dt className="text-xs text-slate-500">Course / group</dt><dd className="mt-1 font-semibold">{data.application.course_name ?? data.application.exam_group ?? 'Not specified'}</dd></div><div><dt className="text-xs text-slate-500">Category</dt><dd className="mt-1 font-semibold">{String(data.application.personal_data?.category ?? 'Not specified')}</dd></div><div><dt className="text-xs text-slate-500">Date of birth</dt><dd className="mt-1 font-semibold">{String(data.application.personal_data?.dob ?? data.application.personal_data?.date_of_birth ?? 'Not specified')}</dd></div></dl>
        {!data.registration && <div className="mt-5 border-t border-slate-200 pt-4"><p className="text-sm leading-6 text-slate-600">This action uses your existing application. It does not change your application data.</p><button className={`${buttonClass} mt-3`} disabled={!canRegister || working} onClick={() => void submitRegistration()}>Submit CAP registration</button>{!registrationOpen && data.enabled && <p className="mt-2 text-xs text-slate-500">{registrationClosedReason}</p>}</div>}
        {data.registration?.status === 'draft' && <div className="mt-5 border-t border-slate-200 pt-4"><p className="text-sm leading-6 text-slate-600">Your existing draft can be submitted while the cycle registration window is open.</p><button className={`${buttonClass} mt-3`} disabled={!canRegister || working} onClick={() => void submitRegistration()}>Submit CAP registration</button></div>}
      </section> : <section className="border border-amber-200 bg-amber-50 p-5"><h2 className="font-semibold text-amber-950">Application required</h2><p className="mt-2 text-sm leading-6 text-amber-900">Create or complete an application before starting CAP registration.</p><Link href="/register" className="mt-3 inline-flex font-semibold text-[#1769aa] underline">Open application registration</Link></section>}
      {data?.registration && <section className="border border-slate-300 bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="font-mono text-xs uppercase tracking-wider text-[#1769aa]">Course preferences</p><h2 className="mt-1 font-serif text-xl font-bold">Choose and order up to 20 options</h2><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">Selections are saved only while the option-entry window is open. The database checks your account, registration, active cycle and every course.</p></div><span className="text-sm font-semibold text-slate-500">{selectedCourses.length} / 20 selected</span></div>
        {data.registration.status !== 'submitted' && <p className="mt-4 border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">Submit your CAP registration first to enter course preferences.</p>}
        {data.registration.status === 'submitted' && !optionsOpen && <p className="mt-4 border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">{optionFormClosedReason}</p>}
        {canEditOptions && <div className="mt-4 grid gap-5 lg:grid-cols-2"><div className="max-h-[28rem] overflow-y-auto border border-slate-200"><ul className="divide-y divide-slate-100">{availableCourses.map((course) => { const isSelected = selectedCourses.includes(course.id); return <li key={course.id} className="flex items-center justify-between gap-3 p-3"><div className="min-w-0"><p className="font-semibold">{course.name}</p><p className="mt-1 text-xs text-slate-500">{course.colleges?.name ?? 'College'} · {course.code} · {course.duration_years} years</p></div><button type="button" onClick={() => toggleCourse(course.id)} className={`shrink-0 rounded-md px-3 py-2 text-xs font-bold ${isSelected ? 'border border-slate-300 bg-white text-slate-700' : 'bg-[#092f52] text-white'}`} aria-pressed={isSelected}>{isSelected ? 'Remove' : 'Add option'}</button></li>; })}</ul>{availableCourses.length === 0 && <p className="p-5 text-sm text-slate-500">No active courses are published yet.</p>}</div><div><h3 className="font-semibold">Your order</h3>{selectedCourses.length === 0 ? <p className="mt-3 border border-dashed border-slate-300 p-5 text-sm text-slate-500">Add courses from the list to build your preference order.</p> : <ol className="mt-3 grid gap-2">{selectedCourses.map((courseId, index) => { const course = availableCourses.find((item) => item.id === courseId); return <li key={courseId} className="flex items-center gap-2 border border-slate-200 p-3"><span className="grid size-7 shrink-0 place-items-center rounded-full bg-slate-100 text-xs font-bold">{index + 1}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{course?.name ?? 'Unavailable course'}</span><span className="text-xs text-slate-500">{course?.colleges?.name ?? 'College'}</span></span><button type="button" className="rounded p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-30" aria-label={`Move ${course?.name ?? 'course'} up`} disabled={index === 0} onClick={() => moveCourse(index, -1)}><ArrowUp size={16} /></button><button type="button" className="rounded p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-30" aria-label={`Move ${course?.name ?? 'course'} down`} disabled={index === selectedCourses.length - 1} onClick={() => moveCourse(index, 1)}><ArrowDown size={16} /></button></li>; })}</ol>}<button className={`${buttonClass} mt-4`} disabled={working} onClick={() => void savePreferences()}>Save preferences</button></div></div>}
        {data.preferences.length > 0 && !canEditOptions && <ol className="mt-4 grid gap-2">{[...data.preferences].sort((a, b) => a.preference_rank - b.preference_rank).map((preference) => <li key={preference.id} className="flex items-center gap-3 border border-slate-200 p-3"><span className="grid size-7 place-items-center rounded-full bg-slate-100 text-xs font-bold">{preference.preference_rank}</span><span className="text-sm font-semibold">{preference.courses?.name ?? 'Course unavailable'}</span><span className="ml-auto text-xs text-slate-500">{preference.courses?.colleges?.name ?? ''}</span></li>)}</ol>}
      </section>}
      <section className="border border-slate-300 bg-white p-5"><div><p className="font-mono text-xs uppercase tracking-wider text-[#1769aa]">Supporting files</p><h2 className="mt-1 font-serif text-xl font-bold">Documents</h2><p className="mt-2 text-sm leading-6 text-slate-600">Files are stored in the private documents bucket. Uploads are limited to PDF, JPEG or PNG, up to 10 MB each.</p></div>
        {data?.application && <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1.4fr_auto]"><label className="grid gap-1.5 text-sm font-medium">Document type<select className={fieldClass} value={documentType} onChange={(event) => setDocumentType(event.target.value)}><option value="domicile">Domicile certificate</option><option value="caste">Caste certificate</option><option value="non_creamy_layer">Non-creamy layer certificate</option><option value="marksheet">Marksheet</option><option value="photo">Student photo</option><option value="other">Other</option></select></label><label className="grid gap-1.5 text-sm font-medium">Choose file<input ref={fileRef} className={`${fieldClass} file:mr-3 file:border-0 file:bg-transparent file:text-sm`} type="file" accept="application/pdf,image/jpeg,image/png" disabled={!registrationOpen || working} onChange={(event) => void uploadDocument(event.target.files?.[0])} /></label><div className="flex items-end"><span className="inline-flex items-center gap-2 text-xs text-slate-500"><Upload size={16} />{registrationOpen ? 'Registration window open' : 'Available during registration'}</span></div></div>}
        {data?.documents.length ? <div className="mt-4 grid gap-2">{data.documents.map((document) => <article key={document.id} className="flex flex-wrap items-center gap-3 border border-slate-200 p-3"><FileText className="shrink-0 text-[#1769aa]" size={18} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{document.file_name}</p><p className="mt-1 text-xs capitalize text-slate-500">{document.document_type.replaceAll('_', ' ')} · {formatDate(document.created_at)}{document.file_size ? ` · ${Math.ceil(document.file_size / 1024)} KB` : ''}</p></div><span className={`rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${document.verification_status === 'verified' ? 'bg-emerald-50 text-emerald-800' : document.verification_status === 'rejected' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800'}`}>{document.verification_status}</span></article>)}</div> : <p className="mt-4 border-t border-dashed border-slate-200 pt-4 text-sm text-slate-500">No supporting documents have been uploaded for this application.</p>}
      </section>
      <footer className="text-center text-xs text-slate-500">CAP submission and option windows are enforced by Supabase. Contact the CET Cell if your application details need correction.</footer>
    </div>
  </main>;
}

function Window({ label, opens, closes }: { label: string; opens: string | null; closes: string | null }) {
  return <div><h3 className="text-sm font-semibold">{label}</h3><p className="mt-1 text-xs leading-5 text-slate-500">{formatDate(opens)} → {formatDate(closes)}</p><p className="mt-1 text-xs font-semibold">{windowOpen(opens, closes) ? 'Window open' : 'Window closed'}</p></div>;
}
