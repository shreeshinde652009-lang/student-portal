'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createClient } from '@/lib/supabase';

export type ModuleSettings = Record<string, boolean | string>;

const MODULE_SWITCHES: ReadonlyArray<readonly [key: string, label: string]> = [
  ['hall_ticket_enabled', 'Hall Ticket module'],
  ['score_card_enabled', 'Score Card module'],
  ['score_card_published', 'Publish Score Card'],
  ['exam_enabled', 'Examination module'],
  ['documents_enabled', 'Document uploads'],
  ['notices_enabled', 'Notices'],
  ['results_enabled', 'Results'],
];

const ANNOUNCEMENT_MAX_LENGTH = 2000;

type SystemSettingsPanelProps = {
  settings: ModuleSettings;
  onSettingsChange: Dispatch<SetStateAction<ModuleSettings>>;
};

export function SystemSettingsPanel({ settings, onSettingsChange }: SystemSettingsPanelProps) {
  const announcementText = String(settings.announcement_text || '');
  const [errorMessage, setErrorMessage] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const savedAnnouncementRef = useRef(announcementText);
  const draftAnnouncementRef = useRef<string | null>(null);
  const announcementSaveRef = useRef<{ inFlight: boolean; queued: string | null }>({ inFlight: false, queued: null });

  useEffect(() => {
    if (announcementText === draftAnnouncementRef.current) {
      draftAnnouncementRef.current = null;
      return;
    }
    // A value that did not originate from this panel's textarea is authoritative,
    // such as module_settings arriving after the panel mounted.
    draftAnnouncementRef.current = null;
    savedAnnouncementRef.current = announcementText;
  }, [announcementText]);

  const saveSetting = async (key: string, value: boolean | string, label: string): Promise<boolean> => {
    setErrorMessage('');
    setStatusMessage('');
    const { data, error } = await createClient().rpc('admin_set_module_setting', {
      p_key: key,
      p_value: value,
    });
    if (error) {
      setErrorMessage(`Unable to update ${label}: ${error.message}`);
      return false;
    }
    if (typeof data !== 'boolean' && typeof data !== 'string') {
      setErrorMessage(`Unable to verify ${label}: the server returned an unexpected value.`);
      return false;
    }
    onSettingsChange((current) => ({ ...current, [key]: data }));
    setStatusMessage(`${label} saved.`);
    return true;
  };

  const persistAnnouncement = async () => {
    const pending = announcementSaveRef.current;
    if (pending.inFlight) return;
    pending.inFlight = true;
    try {
      while (pending.queued !== null) {
        const value = pending.queued;
        pending.queued = null;
        if (value === savedAnnouncementRef.current) continue;
        const saved = await saveSetting('announcement_text', value, 'Announcement text');
        if (!saved) {
          pending.queued = null;
          break;
        }
        savedAnnouncementRef.current = value;
      }
    } finally {
      pending.inFlight = false;
    }
  };

  const handleAnnouncementBlur = (value: string) => {
    const pending = announcementSaveRef.current;
    if (!pending.inFlight && pending.queued === null && value === savedAnnouncementRef.current) return;
    pending.queued = value;
    void persistAnnouncement();
  };

  const handleAnnouncementChange = (value: string) => {
    draftAnnouncementRef.current = value;
    onSettingsChange((current) => ({ ...current, announcement_text: value }));
  };

  return (
    <div className="max-w-3xl">
      <p className="text-sm text-slate-500">Live controls stored in Supabase</p>
      <h2 className="text-3xl font-bold text-[#092f52]">System Settings</h2>
      {errorMessage && (
        <p role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {errorMessage}
        </p>
      )}
      {statusMessage && (
        <p role="status" className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {statusMessage}
        </p>
      )}
      <div className="mt-6 grid gap-3">
        {MODULE_SWITCHES.map(([key, label]) => (
          <label key={key} className="flex items-center justify-between border border-slate-200 bg-white p-4">
            <span className="font-semibold">{label}</span>
            <input
              type="checkbox"
              checked={settings[key] === true}
              onChange={(event) => { void saveSetting(key, event.target.checked, label); }}
            />
          </label>
        ))}
      </div>
      <label className="mt-5 block border border-slate-200 bg-white p-4">
        <span className="font-semibold">Announcement text</span>
        <textarea
          className="mt-2 min-h-24 w-full border border-slate-200 p-3 text-sm"
          maxLength={ANNOUNCEMENT_MAX_LENGTH}
          value={announcementText}
          onChange={(event) => handleAnnouncementChange(event.target.value)}
          onBlur={(event) => { void handleAnnouncementBlur(event.target.value); }}
        />
      </label>
    </div>
  );
}
