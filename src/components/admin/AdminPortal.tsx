'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase';
import { Bell, Building2, CheckCircle2, ClipboardList, FileText, GraduationCap, LayoutDashboard, LogOut, Menu, RefreshCw, Search, Settings, ShieldCheck, Users, X } from 'lucide-react';
import { ExamAdminPanel } from '@/components/admin/ExamAdminPanel';
import { ExamSubmissionsPanel } from '@/components/admin/ExamSubmissionsPanel';
import { QuestionBankPanel } from '@/components/admin/QuestionBankPanel';
import { ExamDaysPanel } from '@/components/admin/ExamDaysPanel';
import { CollegePortal } from '@/components/college/CollegePortal';
import { CapManagementPanel } from '@/components/admin/CapManagementPanel';

type Application = { id: string; application_number?: string; user_id?: string; status?: string; personal_data?: Record<string, unknown>; academic_data?: Record<string, unknown>; created_at?: string };
type ModuleSetting = { key: string; value: unknown };
const parseSettingValue = (value: unknown): boolean | string => {
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'value' in value) return parseSettingValue((value as { value: unknown }).value);
  return String(value ?? '');
};
const nav = [{ id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard }, { id: 'applications', label: 'Applications', icon: ClipboardList }, { id: 'examination', label: 'Examination', icon: ClipboardList }, { id: 'submissions', label: 'Submissions', icon: CheckCircle2 }, { id: 'question-bank', label: 'Question Bank', icon: Search }, { id: 'cap', label: 'CAP Management', icon: GraduationCap }, { id: 'documents', label: 'Documents', icon: FileText }, { id: 'students', label: 'Students', icon: Users }, { id: 'college-portal', label: 'College Portal', icon: Building2 }, { id: 'notices', label: 'Notices', icon: Bell }, { id: 'settings', label: 'System Settings', icon: Settings }];

export default function AdminPortal() {
  const [active, setActive] = useState('applications');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [applications, setApplications] = useState<Application[]>([]);
  const [selected, setSelected] = useState<Application | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [moduleSettings, setModuleSettings] = useState<Record<string, boolean | string>>({});
  const router = useRouter();

  const loadApplications = async () => {
    setLoading(true); setError('');
    const { data, error: dbError } = await createClient().from('applications').select('id, application_number, user_id, status, personal_data, academic_data, created_at').order('created_at', { ascending: false });
    if (dbError) setError('Unable to load applications. Check Supabase permissions.');
    else setApplications(data || []);
    setLoading(false);
  };
  useEffect(() => {
    const supabase = createClient();
    const verifyAdmin = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/admin/login'); return; }
      const { data: profile, error: profileError } = await supabase.from('profiles').select('role').eq('id', user.id).single();
      if (profileError || !['admin', 'super_admin'].includes(profile?.role)) { router.replace('/admin/login'); return; }
      setIsAdmin(true);
      const { data: settingRows } = await supabase.from('module_settings').select('key, value');
      setModuleSettings(Object.fromEntries(((settingRows ?? []) as ModuleSetting[]).map((row) => [row.key, parseSettingValue(row.value)])));
      await loadApplications();
    };
    void verifyAdmin();
  }, [router]);

  useEffect(() => {
    if (!isAdmin) return;
    const supabase = createClient();
    const channel = supabase
      .channel('admin-applications-sync')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'applications' },
        () => { void loadApplications(); },
      );
    void channel.subscribe((status: string) => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn('[v0] Realtime unavailable; applications remain available from the initial query.');
      }
    });
    return () => { void supabase.removeChannel(channel); };
  }, [isAdmin]);
  const filtered = useMemo(() => applications.filter((app) => JSON.stringify(app).toLowerCase().includes(query.toLowerCase())), [applications, query]);
  const getName = (app: Application) => String(app.personal_data?.fullName || app.personal_data?.full_name || 'Unnamed candidate');
  const getEmail = (app: Application) => String(app.personal_data?.email || 'Email unavailable');
  const updateStatus = async (status: string) => { if (!selected) return; const { error: updateError } = await createClient().from('applications').update({ status, updated_at: new Date().toISOString() }).eq('id', selected.id); if (updateError) setError('Unable to update application status.'); else { setSelected({ ...selected, status }); setApplications((items) => items.map((item) => item.id === selected.id ? { ...item, status } : item)); } };
  return <div className="min-h-screen bg-slate-50 text-slate-900 -m-4 md:-m-6 flex">
    <aside className={`${mobileOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0 fixed lg:static inset-y-0 left-0 z-40 w-72 bg-[#092f52] text-white transition-transform flex flex-col`}><div className="h-20 px-6 flex items-center gap-3 border-b border-white/10"><div className="h-11 w-11 rounded-full bg-white p-1"><img src="https://hebbkx1anhila5yf.public.blob.vercel-storage.com/cet%20cell%20official%20logo-EVXGcUThytCHkwOqahzhC0IAo6dk0E.png" alt="CET Cell official logo" className="h-full w-full object-contain" /></div><div><p className="font-bold">CET CELL</p><p className="text-[10px] text-blue-200 uppercase tracking-widest">Maharashtra State</p></div><button className="ml-auto lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X size={20} /></button></div><nav className="p-4 space-y-1">{nav.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => { setActive(id); setMobileOpen(false); }} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm text-left ${active === id ? 'bg-[#e8a317] text-[#092f52] font-semibold' : 'text-blue-50/80 hover:bg-white/10'}`}><Icon size={17} />{label}</button>)}</nav><div className="mt-auto p-5 border-t border-white/10 flex items-center gap-3"><ShieldCheck size={18} className="text-[#e8a317]" /><span className="text-xs">Administrator</span><LogOut size={15} className="ml-auto" /></div></aside>
    {mobileOpen && <button className="fixed inset-0 z-30 bg-slate-950/40 lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close navigation overlay" />}
    <main className="flex-1 min-w-0"><header className="h-20 bg-white border-b border-slate-200 flex items-center justify-between px-4 md:px-8"><div className="flex items-center gap-4"><button className="lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu /></button><div><p className="text-xs text-slate-400 uppercase tracking-wider">State Common Entrance Test Cell</p><h1 className="text-xl font-bold text-[#092f52]">{nav.find((item) => item.id === active)?.label}</h1></div></div><span className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-3 py-1.5">System operational</span></header><section className="p-4 md:p-8 max-w-[1500px] mx-auto">{active === 'college-portal' ? <CollegePortal adminReview /> : active === 'examination' ? <><ExamDaysPanel /><ExamAdminPanel /></> : active === 'submissions' ? <ExamSubmissionsPanel /> : active === 'question-bank' ? <QuestionBankPanel /> : active === 'cap' ? <CapManagementPanel /> : active === 'settings' ? <div className="max-w-3xl"><p className="text-sm text-slate-500">Live controls stored in Supabase</p><h2 className="text-3xl font-bold text-[#092f52]">System Settings</h2><div className="mt-6 grid gap-3">{[['hall_ticket_enabled','Hall Ticket module'],['score_card_enabled','Score Card module'],['score_card_published','Publish Score Card'],['exam_enabled','Examination module'],['documents_enabled','Document uploads'],['notices_enabled','Notices'],['results_enabled','Results']].map(([key,label]) => <label key={key} className="flex items-center justify-between border border-slate-200 bg-white p-4"><span className="font-semibold">{label}</span><input type="checkbox" checked={moduleSettings[key] === true} onChange={async (event) => { const value = event.target.checked; const payload = { value, updated_at: new Date().toISOString() }; const client = createClient(); const { error: updateError } = await client.from('module_settings').update(payload).eq('key', key).select('key, value').single(); if (updateError) { setError(`Unable to update ${label}: ${updateError.message}`); return; } const { data: verifiedRow, error: verifyError } = await client.from('module_settings').select('key, value').eq('key', key).single(); if (verifyError) { setError(`Unable to verify ${label}: ${verifyError.message}`); return; } setModuleSettings((current) => ({ ...current, [key]: parseSettingValue(verifiedRow.value) })); }} /></label>)}</div><label className="mt-5 block border border-slate-200 bg-white p-4"><span className="font-semibold">Announcement text</span><textarea className="mt-2 min-h-24 w-full border border-slate-200 p-3 text-sm" value={String(moduleSettings.announcement_text || '')} onChange={(event) => setModuleSettings((current) => ({ ...current, announcement_text: event.target.value }))} onBlur={async (event) => { const { error: updateError } = await createClient().from('module_settings').update({ value: JSON.stringify(event.target.value), updated_at: new Date().toISOString() }).eq('key', 'announcement_text'); if (updateError) setError('Unable to update announcement.'); }} /></label></div> : active === 'applications' || active === 'students' || active === 'documents' ? <><div className="flex items-end justify-between gap-3 mb-6"><div><p className="text-sm text-slate-500">Admissions management</p><h2 className="text-3xl font-bold text-[#092f52]">Applications</h2></div><button onClick={loadApplications} className="border border-slate-200 bg-white rounded-md p-2.5" aria-label="Refresh applications"><RefreshCw size={17} /></button></div><div className="bg-white border border-slate-200 rounded-lg p-4 mb-5"><div className="relative"><Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by candidate, email or application number" className="w-full border border-slate-200 rounded-md pl-10 pr-3 py-2.5 text-sm" /></div></div>{error && <p className="mb-4 p-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-sm">{error}</p>}<div className="bg-white border border-slate-200 rounded-lg overflow-hidden"><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-4">Candidate</th><th className="p-4">Application no.</th><th className="p-4">Status</th><th className="p-4">Action</th></tr></thead><tbody>{loading ? <tr><td colSpan={4} className="p-8 text-center text-slate-500">Loading applications...</td></tr> : filtered.map((app) => <tr key={app.id} className="border-t border-slate-100"><td className="p-4"><p className="font-semibold">{getName(app)}</p><p className="text-xs text-slate-500">{getEmail(app)}</p></td><td className="p-4 font-mono text-xs">{app.application_number || 'Not assigned'}</td><td className="p-4"><span className="rounded-full border px-2.5 py-1 text-xs font-semibold">{app.status || 'submitted'}</span></td><td className="p-4"><button onClick={() => router.push(`/admin/applications/${app.id}`)} className="text-[#1769aa] font-semibold hover:underline">Review</button></td></tr>)}</tbody></table></div></div></> : <div className="bg-white border border-slate-200 rounded-lg p-12 text-center"><h2 className="text-2xl font-bold text-[#092f52]">{nav.find((item) => item.id === active)?.label}</h2><p className="text-slate-500 mt-2">Select Applications to review live Supabase records.</p></div>}</section></main>
    {selected && <div className="fixed inset-0 z-50 bg-slate-950/40 p-4 flex items-center justify-center"><div className="bg-white rounded-lg shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto"><div className="p-5 border-b flex items-center justify-between"><div><h2 className="text-xl font-bold text-[#092f52]">Application review</h2><p className="text-sm text-slate-500">{getName(selected)} · {selected.application_number}</p></div><button onClick={() => setSelected(null)} aria-label="Close review"><X /></button></div><div className="p-5 grid sm:grid-cols-2 gap-4 text-sm">{Object.entries({ ...selected.personal_data, ...selected.academic_data }).map(([key, value]) => <div key={key}><p className="text-xs uppercase text-slate-400">{key.replaceAll('_', ' ')}</p><p className="font-medium mt-1 break-words">{String(value || 'Not provided')}</p></div>)}</div><div className="p-5 border-t flex flex-wrap gap-3"><button onClick={() => updateStatus('APPROVED')} className="bg-emerald-600 text-white rounded-md px-4 py-2 text-sm font-semibold"><CheckCircle2 size={16} className="inline mr-2" />Confirm</button><button onClick={() => updateStatus('UNDER_REVIEW')} className="border border-blue-300 text-blue-700 rounded-md px-4 py-2 text-sm font-semibold">Mark under review</button><button onClick={() => updateStatus('REJECTED')} className="border border-red-300 text-red-700 rounded-md px-4 py-2 text-sm font-semibold">Reject</button></div></div></div>}
  </div>;
}
