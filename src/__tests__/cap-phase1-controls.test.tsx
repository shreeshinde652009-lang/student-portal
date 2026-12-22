import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { CapManagementPanel } from '@/components/admin/CapManagementPanel';
import { CapRegistrationExperience } from '@/components/student/CapRegistrationExperience';

type QueryResult = { data: unknown; error: null };
type QueryCall = { table: string; action: string; payload?: unknown };
type RpcCall = { name: string; args: Record<string, unknown> };

// The CAP components create their Supabase client at module load, so the mock
// is installed during hoisting and returns a proxy that forwards every call to
// the client prepared for the current test.
const { createClientMock, clientRef } = vi.hoisted(() => {
  const ref: { current: unknown } = { current: null };
  const fn = vi.fn(() => new Proxy({}, {
    get(_target, property) {
      if (!ref.current) throw new Error('Supabase client was not prepared for this test.');
      const value = Reflect.get(ref.current as object, property);
      return typeof value === 'function' ? value.bind(ref.current) : value;
    },
  }));
  return { createClientMock: fn, clientRef: ref };
});

vi.mock('@/lib/supabase', () => ({ createClient: createClientMock }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});

function makeBuilder(
  table: string,
  calls: QueryCall[],
  resolve: (table: string) => QueryResult,
) {
  let action = 'select';
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder.select = chain;
  builder.eq = chain;
  builder.in = chain;
  builder.order = chain;
  builder.limit = chain;
  builder.update = (payload: unknown) => { action = 'update'; calls.push({ table, action, payload }); return builder; };
  builder.insert = (payload: unknown) => { action = 'insert'; calls.push({ table, action, payload }); return builder; };
  builder.upsert = (payload: unknown) => { action = 'upsert'; calls.push({ table, action, payload }); return builder; };
  builder.single = async () => resolve(table);
  builder.maybeSingle = async () => resolve(table);
  builder.then = ((onFulfilled: (value: QueryResult) => unknown, onRejected?: (reason: unknown) => unknown) =>
    Promise.resolve(resolve(table)).then(onFulfilled, onRejected));
  return builder;
}

function hoursFromNow(hours: number) {
  return new Date(Date.now() + hours * 3_600_000).toISOString();
}

function cycleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cycle-1',
    name: 'CAP 2027',
    is_active: true,
    registration_opens_at: hoursFromNow(-2),
    registration_closes_at: hoursFromNow(2),
    option_form_opens_at: hoursFromNow(-2),
    option_form_closes_at: hoursFromNow(2),
    final_submission_deadline: null,
    registration_emergency_closed_at: null,
    registration_emergency_close_reason: null,
    option_form_emergency_closed_at: null,
    option_form_emergency_close_reason: null,
    ...overrides,
  };
}

function createAdminHarness({
  registrationEnabled = false,
  optionFormEnabled = false,
  cycle = cycleRow(),
  audit = [],
}: { registrationEnabled?: boolean; optionFormEnabled?: boolean; cycle?: ReturnType<typeof cycleRow>; audit?: unknown[] } = {}) {
  const calls: QueryCall[] = [];
  const rpcCalls: RpcCall[] = [];
  const rows: Record<string, unknown> = {
    cap_settings: [cycle],
    cap_registrations: [],
    documents: [],
    colleges: [],
    courses: [],
    seat_intake: [],
    cap_audit_log: audit,
    module_settings: [
      { key: 'cap_registration_enabled', value: registrationEnabled },
      { key: 'cap_option_form_enabled', value: optionFormEnabled },
    ],
  };
  const client = {
    from: vi.fn((table: string) => makeBuilder(table, calls, (name) => ({ data: rows[name] ?? [], error: null }))),
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return { data: null, error: null };
    }),
  };
  return { client, calls, rpcCalls };
}

function renderAdmin() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CapManagementPanel />
    </SWRConfig>,
  );
}

function createStudentHarness({
  registrationEnabled,
  optionFormEnabled,
  cycle = cycleRow(),
  registration = null,
  application = {
    id: 'app-1',
    application_number: 'APP-1',
    status: 'APPROVED',
    course_name: 'B.Tech',
    exam_group: null,
    personal_data: { fullName: 'Test Student' },
    academic_data: {},
  },
  preferences = [],
  courses = [{
    id: 'course-1',
    name: 'B.Tech CSE',
    code: 'CSE',
    duration_years: 4,
    college_id: 'college-1',
    colleges: { name: 'Test College', code: 'TC' },
  }],
}: {
  registrationEnabled: boolean;
  optionFormEnabled: boolean;
  cycle?: ReturnType<typeof cycleRow>;
  registration?: unknown;
  application?: unknown;
  preferences?: unknown[];
  courses?: unknown[];
}) {
  const rpcCalls: RpcCall[] = [];
  const rows: Record<string, unknown> = {
    module_settings: [
      { key: 'cap_registration_enabled', value: registrationEnabled },
      { key: 'cap_option_form_enabled', value: optionFormEnabled },
    ],
    cap_settings: cycle,
    applications: application,
    courses,
    cap_registrations: registration,
    documents: [],
    cap_options: preferences,
  };
  const client = {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: 'student-1' } }, error: null })),
    },
    from: vi.fn((table: string) => makeBuilder(table, [], (name) => ({ data: rows[name] ?? null, error: null }))),
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return { data: 1, error: null };
    }),
  };
  return { client, rpcCalls };
}

function renderStudent() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CapRegistrationExperience />
    </SWRConfig>,
  );
}

beforeEach(() => {
  clientRef.current = null;
});

afterEach(() => cleanup());

describe('CAP Phase 1 admin controls', () => {
  it('shows independent CAP registration and Option Form switches, both OFF by default', async () => {
    const harness = createAdminHarness();
    clientRef.current = harness.client;
    renderAdmin();

    const registrationSwitch = (await screen.findByLabelText('Enable CAP registration')) as HTMLInputElement;
    const optionSwitch = screen.getByLabelText('Enable Option Form') as HTMLInputElement;
    expect(registrationSwitch.checked).toBe(false);
    expect(optionSwitch.checked).toBe(false);
    expect(screen.getByText('Reg OFF · Options OFF')).toBeTruthy();
    expect(screen.getByText('Final submission deadline')).toBeTruthy();
  });

  it('requires confirmation and calls the audited admin RPC for each module independently', async () => {
    const harness = createAdminHarness({ optionFormEnabled: true });
    clientRef.current = harness.client;
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderAdmin();

    const registrationSwitch = await screen.findByLabelText('Enable CAP registration');
    fireEvent.click(registrationSwitch);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(harness.rpcCalls).toHaveLength(0);

    confirmSpy.mockReturnValue(true);
    fireEvent.click(registrationSwitch);
    expect(await screen.findByText('CAP registration is now enabled.')).toBeTruthy();
    expect(harness.rpcCalls[0]).toEqual({
      name: 'admin_set_cap_module_enabled',
      args: { p_key: 'cap_registration_enabled', p_enabled: true },
    });

    const optionSwitch = screen.getByLabelText('Enable Option Form') as HTMLInputElement;
    expect(optionSwitch.checked).toBe(true);
    fireEvent.click(optionSwitch);
    expect(await screen.findByText('The Option Form is now disabled.')).toBeTruthy();
    expect(harness.rpcCalls[1]).toEqual({
      name: 'admin_set_cap_module_enabled',
      args: { p_key: 'cap_option_form_enabled', p_enabled: false },
    });
    expect(confirmSpy).toHaveBeenCalledTimes(3);
  });

  it('saves the final submission deadline on an existing cycle through admin_save_cap_cycle without direct table writes', async () => {
    const harness = createAdminHarness();
    clientRef.current = harness.client;
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderAdmin();

    await screen.findByLabelText('Enable CAP registration');
    fireEvent.click(screen.getByRole('tab', { name: 'Cycles & windows' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    const deadlineInput = screen.getByLabelText('Final submission deadline') as HTMLInputElement;
    fireEvent.change(deadlineInput, { target: { value: '2027-02-01T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: /save cycle/i }));

    await waitFor(() => {
      expect(harness.rpcCalls.some((call) => call.name === 'admin_save_cap_cycle')).toBe(true);
    });
    const rpcCall = harness.rpcCalls.find((call) => call.name === 'admin_save_cap_cycle');
    expect(rpcCall?.args.p_id).toBe('cycle-1');
    expect(rpcCall?.args.p_final_submission_deadline).toBe(new Date('2027-02-01T10:00').toISOString());
    expect('updated_at' in (rpcCall?.args ?? {})).toBe(false);
    expect(harness.calls.some((call) => call.table === 'cap_settings' && call.action !== 'select')).toBe(false);
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('Save changes to this CAP cycle'));
  });

  it('creates a new cycle through admin_save_cap_cycle with a null id', async () => {
    const harness = createAdminHarness();
    clientRef.current = harness.client;
    renderAdmin();

    await screen.findByLabelText('Enable CAP registration');
    fireEvent.click(screen.getByRole('tab', { name: 'Cycles & windows' }));
    fireEvent.change(screen.getByLabelText('Cycle name'), { target: { value: 'CAP 2028' } });
    fireEvent.click(screen.getByRole('button', { name: /save cycle/i }));

    await waitFor(() => {
      expect(harness.rpcCalls.some((call) => call.name === 'admin_save_cap_cycle')).toBe(true);
    });
    const rpcCall = harness.rpcCalls.find((call) => call.name === 'admin_save_cap_cycle');
    expect(rpcCall?.args).toMatchObject({ p_id: null, p_name: 'CAP 2028' });
    expect(harness.calls.some((call) => call.table === 'cap_settings' && call.action !== 'select')).toBe(false);
  });

  it('requires a mandatory reason in the emergency close dialog and calls the admin RPC', async () => {
    const harness = createAdminHarness();
    clientRef.current = harness.client;
    renderAdmin();

    await screen.findByLabelText('Enable CAP registration');
    fireEvent.click(screen.getAllByRole('button', { name: 'Emergency close' })[0]);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Emergency close CAP registration')).toBeTruthy();
    const reasonInput = screen.getByLabelText('Mandatory reason');
    fireEvent.change(reasonInput, { target: { value: 'ab' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm emergency close' }));

    expect(within(dialog).getByRole('alert').textContent).toContain('at least 3 characters');
    expect(harness.rpcCalls).toHaveLength(0);

    fireEvent.change(reasonInput, { target: { value: 'Technical maintenance on the admission server' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm emergency close' }));

    await waitFor(() => {
      expect(harness.rpcCalls[0]).toEqual({
        name: 'admin_emergency_close_cap_module',
        args: {
          p_cap_setting_id: 'cycle-1',
          p_module: 'registration',
          p_reason: 'Technical maintenance on the admission server',
        },
      });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(/was emergency-closed/)).toBeTruthy();
  });

  it('shows an active emergency closure with its reason and lifts it after confirmation', async () => {
    const harness = createAdminHarness({
      cycle: cycleRow({
        registration_emergency_closed_at: hoursFromNow(-1),
        registration_emergency_close_reason: 'Server outage',
      }),
    });
    clientRef.current = harness.client;
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderAdmin();

    expect(await screen.findByText(/Emergency closed/)).toBeTruthy();
    expect(screen.getByText('Reason: Server outage')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lift emergency closure' }));

    await waitFor(() => {
      expect(harness.rpcCalls[0]).toEqual({
        name: 'admin_lift_cap_emergency_close',
        args: { p_cap_setting_id: 'cycle-1', p_module: 'registration' },
      });
    });
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('Lift the emergency closure'));
  });

  it('shows settings changes and emergency closures in the CAP audit trail', async () => {
    const audit = [
      {
        id: 'a1',
        actor_id: 'admin-1',
        actor_email: 'admin@example.com',
        actor_role: 'admin',
        table_name: 'module_settings',
        record_id: '11111111-1111-1111-1111-111111111111',
        action: 'UPDATE',
        before_state: { key: 'cap_option_form_enabled', value: false },
        after_state: { key: 'cap_option_form_enabled', value: true },
        created_at: new Date().toISOString(),
      },
      {
        id: 'a2',
        actor_id: 'admin-1',
        table_name: 'cap_settings',
        record_id: 'cycle-1',
        action: 'UPDATE',
        before_state: { registration_emergency_close_reason: null },
        after_state: { registration_emergency_close_reason: 'Server outage' },
        created_at: new Date().toISOString(),
      },
    ];
    const harness = createAdminHarness({ audit });
    clientRef.current = harness.client;
    renderAdmin();

    await screen.findByLabelText('Enable CAP registration');
    fireEvent.click(screen.getByRole('tab', { name: 'Audit trail' }));
    expect(await screen.findByText('module settings')).toBeTruthy();
    expect(screen.getByText('admin@example.com · admin')).toBeTruthy();
    expect(screen.getByText(/Server outage/)).toBeTruthy();
  });
});

describe('CAP Phase 1 student gates', () => {
  const submittedRegistration = {
    id: 'reg-1',
    status: 'submitted',
    submitted_at: new Date().toISOString(),
    cap_setting_id: 'cycle-1',
    created_at: new Date().toISOString(),
  };

  it('keeps the Option Form usable when only the Option Form switch is ON', async () => {
    const harness = createStudentHarness({
      registrationEnabled: false,
      optionFormEnabled: true,
      registration: submittedRegistration,
      preferences: [],
    });
    clientRef.current = harness.client;
    renderStudent();

    expect(await screen.findByRole('button', { name: 'Add option' })).toBeTruthy();
    expect(screen.getByText('CAP registration is currently unavailable')).toBeTruthy();
    expect(document.body.textContent).toContain('Registration OFF · Option Form ON');

    fireEvent.click(screen.getByRole('button', { name: 'Add option' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => {
      expect(harness.rpcCalls[0]).toEqual({
        name: 'save_cap_options',
        args: { p_registration_id: 'reg-1', p_course_ids: ['course-1'] },
      });
    });
  });

  it('closes option editing when the independent Option Form switch is OFF', async () => {
    const harness = createStudentHarness({
      registrationEnabled: true,
      optionFormEnabled: false,
      registration: submittedRegistration,
    });
    clientRef.current = harness.client;
    renderStudent();

    expect(await screen.findByText('The option-entry form is switched off by the CET Cell.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add option' })).toBeNull();
    expect(document.body.textContent).toContain('Registration ON · Option Form OFF');
  });

  it('closes the Option Form after an emergency close and shows the recorded reason', async () => {
    const harness = createStudentHarness({
      registrationEnabled: true,
      optionFormEnabled: true,
      cycle: cycleRow({
        option_form_emergency_closed_at: hoursFromNow(-1),
        option_form_emergency_close_reason: 'Scheduled maintenance',
      }),
      registration: submittedRegistration,
    });
    clientRef.current = harness.client;
    renderStudent();

    expect(await screen.findByText('The option-entry form was closed by the CET Cell: Scheduled maintenance')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add option' })).toBeNull();
  });

  it('closes both modules after the final submission deadline passes', async () => {
    const harness = createStudentHarness({
      registrationEnabled: true,
      optionFormEnabled: true,
      cycle: cycleRow({ final_submission_deadline: hoursFromNow(-1) }),
      registration: submittedRegistration,
    });
    clientRef.current = harness.client;
    renderStudent();

    expect(await screen.findByText('The final submission deadline has passed.')).toBeTruthy();
    expect(screen.getByText('Deadline passed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add option' })).toBeNull();
  });

  it('keeps the existing permanent Option Form lock for a locked registration', async () => {
    const harness = createStudentHarness({
      registrationEnabled: true,
      optionFormEnabled: true,
      registration: { ...submittedRegistration, status: 'locked' },
      preferences: [{
        id: 'pref-1',
        course_id: 'course-1',
        preference_rank: 1,
        courses: {
          id: 'course-1',
          name: 'B.Tech CSE',
          code: 'CSE',
          duration_years: 4,
          colleges: { name: 'Test College', code: 'TC' },
        },
      }],
    });
    clientRef.current = harness.client;
    renderStudent();

    expect(await screen.findByText('B.Tech CSE')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add option' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save preferences' })).toBeNull();
  });

  it('blocks registration submission during a registration emergency close', async () => {
    const harness = createStudentHarness({
      registrationEnabled: true,
      optionFormEnabled: false,
      cycle: cycleRow({
        registration_emergency_closed_at: hoursFromNow(-1),
        registration_emergency_close_reason: 'Weather emergency',
      }),
      registration: null,
    });
    clientRef.current = harness.client;
    renderStudent();

    const submitButton = (await screen.findByRole('button', { name: 'Submit CAP registration' })) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(true);
    expect(screen.getByText('Registration was closed by the CET Cell: Weather emergency')).toBeTruthy();
  });
});
