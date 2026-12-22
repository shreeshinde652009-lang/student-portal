import { useState, type Dispatch, type SetStateAction } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SystemSettingsPanel, type ModuleSettings } from '@/components/admin/SystemSettingsPanel';

const { createClientMock } = vi.hoisted(() => ({ createClientMock: vi.fn() }));
vi.mock('@/lib/supabase', () => ({ createClient: createClientMock }));

/**
 * F-1 and F-3 regression tests. The documentation assertions read repository
 * text only: they do not connect to Supabase, execute SQL, or apply migrations.
 */

const operationalPath = join(process.cwd(), 'supabase', 'release-notes', 'phase-1-operational-sequence.md');
const operational = readFileSync(operationalPath, 'utf8');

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

function loadedSettings(announcement: string): ModuleSettings {
  return { ...emptySettings(), announcement_text: announcement };
}

function renderControllablePanel(initial: ModuleSettings) {
  let updateSettings: Dispatch<SetStateAction<ModuleSettings>> | null = null;
  function Harness() {
    const [settings, setSettings] = useState<ModuleSettings>(initial);
    updateSettings = setSettings;
    return <SystemSettingsPanel settings={settings} onSettingsChange={setSettings} />;
  }
  const view = render(<Harness />);
  return {
    textarea: () => screen.getByLabelText('Announcement text') as HTMLTextAreaElement,
    setSettings(next: SetStateAction<ModuleSettings>) {
      act(() => {
        updateSettings?.(next);
      });
    },
    unmount: view.unmount,
  };
}

function rpcClient(result: { data: unknown; error: null | { message: string } }) {
  const rpc = vi.fn(async () => result);
  const from = vi.fn();
  return { rpc, from };
}

afterEach(() => cleanup());

describe('F-1 — SystemSettingsPanel announcement state synchronization', () => {
  it('adopts announcement text loaded after mount so an untouched blur does not call the RPC', async () => {
    const { rpc, from } = rpcClient({ data: 'Loaded announcement', error: null });
    createClientMock.mockReturnValue({ rpc, from });
    const panel = renderControllablePanel(emptySettings());

    expect(panel.textarea().value).toBe('');

    panel.setSettings(loadedSettings('Loaded announcement'));
    await waitFor(() => expect(panel.textarea().value).toBe('Loaded announcement'));

    fireEvent.blur(panel.textarea());
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it('saves exactly once when the announcement is edited and blurred after a late load', async () => {
    const { rpc, from } = rpcClient({ data: 'Edited announcement', error: null });
    createClientMock.mockReturnValue({ rpc, from });
    const panel = renderControllablePanel(emptySettings());

    panel.setSettings(loadedSettings('Loaded announcement'));
    await waitFor(() => expect(panel.textarea().value).toBe('Loaded announcement'));

    fireEvent.change(panel.textarea(), { target: { value: 'Edited announcement' } });
    fireEvent.blur(panel.textarea());

    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    expect(rpc).toHaveBeenCalledWith('admin_set_module_setting', {
      p_key: 'announcement_text',
      p_value: 'Edited announcement',
    });
    expect((await screen.findByRole('status')).textContent).toContain('Announcement text saved.');

    fireEvent.blur(panel.textarea());
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(from).not.toHaveBeenCalled();
  });

  it('does not treat a failed RPC as saved and retries on the next blur', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'Admin access required' } })
      .mockResolvedValueOnce({ data: 'Retry announcement', error: null });
    const from = vi.fn();
    createClientMock.mockReturnValue({ rpc, from });
    const panel = renderControllablePanel(loadedSettings('Old announcement'));

    fireEvent.change(panel.textarea(), { target: { value: 'Retry announcement' } });
    fireEvent.blur(panel.textarea());

    expect((await screen.findByRole('alert')).textContent).toContain('Admin access required');
    expect(screen.queryByRole('status')).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);

    fireEvent.blur(panel.textarea());
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(rpc).toHaveBeenNthCalledWith(2, 'admin_set_module_setting', {
      p_key: 'announcement_text',
      p_value: 'Retry announcement',
    });
    expect((await screen.findByRole('status')).textContent).toContain('Announcement text saved.');
    expect(from).not.toHaveBeenCalled();
  });

  it('does not issue a duplicate RPC when blur fires again while a save is in flight', async () => {
    let resolveRpc: ((result: { data: unknown; error: null | { message: string } }) => void) | undefined;
    const rpc = vi.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: null | { message: string } }>>();
    rpc.mockImplementation(() => new Promise((resolve) => {
      resolveRpc = resolve;
    }));
    const from = vi.fn();
    createClientMock.mockReturnValue({ rpc, from });
    const panel = renderControllablePanel(loadedSettings('Old announcement'));

    fireEvent.change(panel.textarea(), { target: { value: 'In-flight announcement' } });
    fireEvent.blur(panel.textarea());
    fireEvent.blur(panel.textarea());
    expect(rpc).toHaveBeenCalledTimes(1);

    resolveRpc?.({ data: 'In-flight announcement', error: null });
    expect((await screen.findByRole('status')).textContent).toContain('Announcement text saved.');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(from).not.toHaveBeenCalled();
  });
});

describe('F-3 — rollback reconciliation documentation', () => {
  it('no longer requires the staging schema to match the original baseline exactly', () => {
    expect(operational).not.toMatch(/returns to the captured baseline/i);
    expect(operational).toMatch(/match the captured baseline except for the four intentionally retained/i);
    expect(operational).toMatch(/judged by the\s+rollback reconciliation criteria, not by an exact schema match/i);
    expect(operational).toMatch(/compare with the captured\s+pre-Phase-1 baseline using the rollback reconciliation criteria/i);
  });

  it('documents the four intentionally retained differences and the success criteria', () => {
    const section = operational.match(/### Rollback reconciliation criteria([\s\S]*?)### Emergency notes/)?.[1] ?? '';
    expect(section).toMatch(/not\*\* expected to be an exact\s+schema match with the original pre-Phase-1 baseline/i);
    expect(section).toContain('cap_audit_log.actor_email');
    expect(section).toContain('cap_audit_log.actor_role');
    expect(section).toContain('actor_id → auth.users');
    expect(section).toContain('public.cap_phase1_rollback_archive');
    expect(section).toMatch(/rollback is considered successful when every other/i);
    expect(section).toMatch(/remain\s+`false`/i);
  });
});
