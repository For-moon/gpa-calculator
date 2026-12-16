import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, createSampleSemesters } from '../engine/presets';
import type { AppWorkspace } from '../engine/types';
import { exportProfileJson, exportWorkspaceJson, validateImportedPayload } from '../engine/validation';
import type { R2Config } from '../r2.config';
import type { StorageAdapter } from '../storage/adapter';
import {
  R2ClientError,
  type R2Client,
  type R2LoadedPayload,
  type R2ObjectInfo,
} from '../storage/r2Client';
import { WorkspaceProvider, useWorkspaceStore } from '../state/useWorkspaceStore';
import { R2Modal } from './R2Modal';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const UNCONFIGURED_R2: R2Config = {
  workerUrl: 'https://YOUR-WORKER.workers.dev',
  syncToken: 'YOUR_SECRET_SYNC_TOKEN',
};

const VALID_R2_CONFIG: R2Config = {
  workerUrl: 'https://gpa-r2.workers.dev',
  syncToken: 'valid-secret-token',
};

function createMemoryAdapter(): StorageAdapter {
  return {
    loadWorkspace: async () => null,
    saveWorkspace: async () => ({ ok: true }),
  };
}

function WorkspaceProbe() {
  const { workspace, activeProfile, r2Sync, actions } = useWorkspaceStore();
  return (
    <>
      <div data-testid="workspace-probe">
        {`${workspace.profiles.length}|${activeProfile.id}|${activeProfile.name}|${activeProfile.semesters.length}`}
      </div>
      <div data-testid="r2sync-probe">{JSON.stringify(r2Sync.keyByProfileId)}</div>
      <button
        type="button"
        data-testid="probe-rename-active"
        onClick={() => actions.renameProfile(activeProfile.id, 'Hồ sơ Đổi Tên Mới')}
      >
        Rename Active
      </button>
      <button
        type="button"
        data-testid="probe-switch-next"
        onClick={() => {
          const other = workspace.profiles.find((p) => p.id !== activeProfile.id);
          if (other) actions.switchProfile(other.id);
        }}
      >
        Switch Next
      </button>
    </>
  );
}

function createMockR2Client(overrides?: Partial<R2Client>): R2Client {
  return {
    listObjects: vi.fn<R2Client['listObjects']>(async () => []),
    loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async () => {
      throw new R2ClientError('Not mocked', 404);
    }),
    saveJsonToR2: vi.fn<R2Client['saveJsonToR2']>(async (key: string) => ({
      key,
      size: 512,
      uploaded: '2026-12-16T04:00:00.000Z',
      kind: 'profile',
    })),
    deleteObjectFromR2: vi.fn<R2Client['deleteObjectFromR2']>(async () => undefined),
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderR2Modal(opts?: {
  isOpen?: boolean;
  onClose?: () => void;
  config?: R2Config;
  client?: R2Client;
  initialWorkspace?: AppWorkspace;
}) {
  const starter = createDefaultProfile('Hồ sơ gốc');
  const initialWorkspace: AppWorkspace = opts?.initialWorkspace ?? {
    schemaVersion: 1,
    activeProfileId: starter.id,
    profiles: [starter],
  };
  const onClose = opts?.onClose ?? vi.fn();

  const utils = render(
    <WorkspaceProvider
      adapter={createMemoryAdapter()}
      initialWorkspace={initialWorkspace}
    >
      <WorkspaceProbe />
      <R2Modal
        isOpen={opts?.isOpen ?? true}
        onClose={onClose}
        config={opts?.config}
        client={opts?.client}
      />
    </WorkspaceProvider>,
  );

  return { ...utils, onClose, starter, initialWorkspace };
}

describe('R2Modal', () => {
  it('does not render dialog or fetch objects when closed', () => {
    const client = createMockR2Client();
    renderR2Modal({ isOpen: false, client });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(client.listObjects).not.toHaveBeenCalled();
  });

  it('renders Vietnamese setup instructions referencing src/r2.config.ts and HUONG_DAN_R2.md when unconfigured', () => {
    const { onClose } = renderR2Modal({ config: UNCONFIGURED_R2 });

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveTextContent(/src\/r2\.config\.ts/i);
    expect(dialog).toHaveTextContent(/HUONG_DAN_R2\.md/);
    expect(screen.queryByRole('button', { name: 'Lưu hồ sơ lên R2' })).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('auto-lists R2 objects on open, formats badges/sizes, and refreshes on click', async () => {
    const user = userEvent.setup();
    const initialItems: R2ObjectInfo[] = [
      {
        key: 'profiles/sv-a.json',
        size: 1536,
        uploaded: '2026-12-16T03:00:00.000Z',
        kind: 'profile',
      },
      {
        key: 'workspace-backup.json',
        size: 512,
        uploaded: '2026-12-16T03:05:00.000Z',
        kind: 'workspace',
      },
      {
        key: 'manual-upload.json',
        size: 2048,
        uploaded: '2026-12-16T03:10:00.000Z',
        kind: null,
      },
    ];
    const refreshedItems: R2ObjectInfo[] = [
      ...initialItems,
      {
        key: 'profiles/sv-b.json',
        size: 900,
        uploaded: '2026-12-16T03:20:00.000Z',
        kind: 'profile',
      },
    ];

    const listObjects = vi
      .fn<R2Client['listObjects']>()
      .mockResolvedValueOnce(initialItems)
      .mockResolvedValueOnce(refreshedItems);

    const client = createMockR2Client({ listObjects });
    renderR2Modal({ config: VALID_R2_CONFIG, client });

    expect(await screen.findByText('profiles/sv-a.json')).toBeInTheDocument();
    expect(screen.getByText('workspace-backup.json')).toBeInTheDocument();
    expect(screen.getByText('manual-upload.json')).toBeInTheDocument();

    const profileRow = screen.getByRole('listitem', { name: 'profiles/sv-a.json' });
    expect(within(profileRow).getByText('Hồ sơ')).toBeInTheDocument();
    expect(within(profileRow).getByText(/1\.5 KB/i)).toBeInTheDocument();

    const wsRow = screen.getByRole('listitem', { name: 'workspace-backup.json' });
    expect(within(wsRow).getByText('Workspace')).toBeInTheDocument();
    expect(within(wsRow).getByText(/512 B/i)).toBeInTheDocument();

    const manualRow = screen.getByRole('listitem', { name: 'manual-upload.json' });
    expect(within(manualRow).getByText('JSON')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Làm mới/i }));
    expect(await screen.findByText('profiles/sv-b.json')).toBeInTheDocument();
    expect(listObjects).toHaveBeenCalledTimes(2);
  });

  it('loads a remote profile into WorkspaceProvider as new profile or overwrite', async () => {
    const user = userEvent.setup();
    const remoteProfile = createDefaultProfile('Hồ sơ R2 Kinh tế');
    remoteProfile.semesters = createSampleSemesters();
    const validated = validateImportedPayload(exportProfileJson(remoteProfile));
    if (!validated.ok) throw new Error('Expected valid payload');

    const client = createMockR2Client({
      listObjects: vi.fn<R2Client['listObjects']>(async () => [
        {
          key: 'profiles/kinh-te.json',
          size: 1200,
          uploaded: '2026-12-16T03:00:00.000Z',
          kind: 'profile',
        },
      ]),
      loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => ({
        key,
        result: validated,
      })),
    });

    const { onClose } = renderR2Modal({ config: VALID_R2_CONFIG, client });

    const row = await screen.findByRole('listitem', { name: 'profiles/kinh-te.json' });
    await user.click(within(row).getByRole('button', { name: 'Tải về' }));

    expect(client.loadJsonFromR2).toHaveBeenCalledWith('profiles/kinh-te.json');
    expect(await screen.findByText('Hồ sơ R2 Kinh tế', { selector: 'strong' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Thêm thành hồ sơ mới' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    const probe = screen.getByTestId('workspace-probe').textContent ?? '';
    expect(probe).toMatch(/^2\|/);
    expect(probe).toContain('Hồ sơ R2 Kinh tế|2');
  });

  it('overwrites matching profile or restores full workspace from R2', async () => {
    const user = userEvent.setup();
    const starter = createDefaultProfile('Hồ sơ gốc');
    const updatedStarter = {
      ...starter,
      name: 'Hồ sơ gốc cập nhật R2',
      semesters: createSampleSemesters(),
    };
    const p1 = createDefaultProfile('Bạn A');
    const p2 = createDefaultProfile('Bạn B');
    const remoteWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: p2.id,
      profiles: [p1, p2],
    };

    const validatedProfile = validateImportedPayload(exportProfileJson(updatedStarter));
    const validatedWorkspace = validateImportedPayload(exportWorkspaceJson(remoteWorkspace));
    if (!validatedProfile.ok || !validatedWorkspace.ok) {
      throw new Error('Expected valid payloads');
    }

    const client = createMockR2Client({
      listObjects: vi.fn<R2Client['listObjects']>(async () => [
        {
          key: 'profiles/goc.json',
          size: 1100,
          uploaded: '2026-12-16T03:00:00.000Z',
          kind: 'profile',
        },
        {
          key: 'workspace-backup.json',
          size: 2200,
          uploaded: '2026-12-16T03:01:00.000Z',
          kind: 'workspace',
        },
      ]),
      loadJsonFromR2: vi
        .fn<R2Client['loadJsonFromR2']>()
        .mockResolvedValueOnce({ key: 'profiles/goc.json', result: validatedProfile })
        .mockResolvedValueOnce({ key: 'workspace-backup.json', result: validatedWorkspace }),
    });

    const onClose = vi.fn();
    renderR2Modal({
      config: VALID_R2_CONFIG,
      client,
      onClose,
      initialWorkspace: {
        schemaVersion: 1,
        activeProfileId: starter.id,
        profiles: [starter],
      },
    });

    const profileRow = await screen.findByRole('listitem', { name: 'profiles/goc.json' });
    await user.click(within(profileRow).getByRole('button', { name: 'Tải về' }));
    await user.click(await screen.findByRole('button', { name: 'Ghi đè hồ sơ trùng' }));

    expect(screen.getByTestId('workspace-probe').textContent).toBe(
      `1|${starter.id}|Hồ sơ gốc cập nhật R2|2`,
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    // Load workspace backup
    const wsRow = screen.getByRole('listitem', { name: 'workspace-backup.json' });
    await user.click(within(wsRow).getByRole('button', { name: 'Tải về' }));
    await user.click(
      await screen.findByRole('button', { name: 'Khôi phục toàn bộ Workspace' }),
    );

    expect(screen.getByTestId('workspace-probe').textContent).toBe(
      `2|${p2.id}|Bạn B|0`,
    );
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('saves active profile and workspace to R2, requiring confirmation if target key already exists', async () => {
    const user = userEvent.setup();
    const listObjects = vi
      .fn<R2Client['listObjects']>()
      .mockResolvedValueOnce([
        {
          key: 'profiles/ho-so-goc.json',
          size: 800,
          uploaded: '2026-12-16T03:00:00.000Z',
          kind: 'profile',
        },
      ])
      .mockResolvedValueOnce([
        {
          key: 'profiles/ho-so-goc.json',
          size: 900,
          uploaded: '2026-12-16T03:10:00.000Z',
          kind: 'profile',
        },
      ])
      .mockResolvedValueOnce([
        {
          key: 'profiles/ho-so-goc.json',
          size: 900,
          uploaded: '2026-12-16T03:10:00.000Z',
          kind: 'profile',
        },
        {
          key: 'workspace-backup.json',
          size: 1600,
          uploaded: '2026-12-16T03:15:00.000Z',
          kind: 'workspace',
        },
      ]);

    const saveJsonToR2 = vi.fn<R2Client['saveJsonToR2']>(async (key: string) => ({
      key,
      size: 900,
      uploaded: '2026-12-16T03:10:00.000Z',
      kind: key.includes('workspace') ? 'workspace' : 'profile',
    }));

    const client = createMockR2Client({ listObjects, saveJsonToR2 });
    renderR2Modal({ config: VALID_R2_CONFIG, client });

    const profileInput = await screen.findByLabelText('Tên tệp hồ sơ trên R2');
    expect(profileInput).toHaveValue('profiles/ho-so-goc.json');

    // Existing key -> prompts inline confirmation before calling saveJsonToR2
    await user.click(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' }));
    expect(saveJsonToR2).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Tệp đã tồn tại trên R2 — Xác nhận ghi đè\?/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Xác nhận ghi đè' }));
    await waitFor(() => {
      expect(saveJsonToR2).toHaveBeenCalledTimes(1);
    });
    expect(saveJsonToR2.mock.calls[0][0]).toBe('profiles/ho-so-goc.json');
    const savedProfileParsed = validateImportedPayload(saveJsonToR2.mock.calls[0][1]);
    expect(savedProfileParsed.ok && savedProfileParsed.kind === 'profile').toBe(true);

    // New workspace key -> saves immediately without overwrite confirmation
    const wsInput = screen.getByLabelText('Tên tệp toàn bộ Workspace trên R2');
    expect(wsInput).toHaveValue('workspace-backup.json');
    await user.click(screen.getByRole('button', { name: 'Lưu toàn bộ lên R2' }));

    await waitFor(() => {
      expect(saveJsonToR2).toHaveBeenCalledTimes(2);
    });
    expect(saveJsonToR2.mock.calls[1][0]).toBe('workspace-backup.json');
    const savedWsParsed = validateImportedPayload(saveJsonToR2.mock.calls[1][1]);
    expect(savedWsParsed.ok && savedWsParsed.kind === 'workspace').toBe(true);
    expect(listObjects).toHaveBeenCalledTimes(3);
  });

  it('handles row overwrite for known kind (1-click confirm) and kind === null (2-choice prompt)', async () => {
    const user = userEvent.setup();
    const items: R2ObjectInfo[] = [
      {
        key: 'profiles/old.json',
        size: 700,
        uploaded: '2026-12-16T03:00:00.000Z',
        kind: 'profile',
      },
      {
        key: 'ws-old.json',
        size: 1400,
        uploaded: '2026-12-16T03:02:00.000Z',
        kind: 'workspace',
      },
      {
        key: 'manual.json',
        size: 900,
        uploaded: '2026-12-16T03:04:00.000Z',
        kind: null,
      },
    ];

    const saveJsonToR2 = vi.fn<R2Client['saveJsonToR2']>(async (key: string) => ({
      key,
      size: 900,
      uploaded: '2026-12-16T03:20:00.000Z',
      kind: 'profile',
    }));
    const listObjects = vi.fn<R2Client['listObjects']>(async () => items);
    const client = createMockR2Client({ listObjects, saveJsonToR2 });

    renderR2Modal({ config: VALID_R2_CONFIG, client });

    // 1. Known profile kind
    const profileRow = await screen.findByRole('listitem', { name: 'profiles/old.json' });
    await user.click(within(profileRow).getByRole('button', { name: 'Ghi đè' }));
    expect(
      within(profileRow).getByText("Ghi đè 'profiles/old.json' bằng hồ sơ 'Hồ sơ gốc'?"),
    ).toBeInTheDocument();
    await user.click(within(profileRow).getByRole('button', { name: 'Xác nhận ghi đè' }));

    await waitFor(() => expect(saveJsonToR2).toHaveBeenCalledTimes(1));
    expect(saveJsonToR2.mock.calls[0][0]).toBe('profiles/old.json');
    const firstPayload = validateImportedPayload(saveJsonToR2.mock.calls[0][1]);
    expect(firstPayload.ok && firstPayload.kind === 'profile').toBe(true);

    // 2. Known workspace kind
    const wsRow = screen.getByRole('listitem', { name: 'ws-old.json' });
    await user.click(within(wsRow).getByRole('button', { name: 'Ghi đè' }));
    expect(
      within(wsRow).getByText("Ghi đè 'ws-old.json' bằng toàn bộ Workspace?"),
    ).toBeInTheDocument();
    await user.click(within(wsRow).getByRole('button', { name: 'Xác nhận ghi đè' }));

    await waitFor(() => expect(saveJsonToR2).toHaveBeenCalledTimes(2));
    expect(saveJsonToR2.mock.calls[1][0]).toBe('ws-old.json');
    const secondPayload = validateImportedPayload(saveJsonToR2.mock.calls[1][1]);
    expect(secondPayload.ok && secondPayload.kind === 'workspace').toBe(true);

    // 3. Unknown kind (kind === null) -> 2-choice prompt
    const manualRow = screen.getByRole('listitem', { name: 'manual.json' });
    await user.click(within(manualRow).getByRole('button', { name: 'Ghi đè' }));
    const overwriteProfileBtn = within(manualRow).getByRole('button', {
      name: 'Ghi đè bằng hồ sơ hiện tại',
    });
    const overwriteWsBtn = within(manualRow).getByRole('button', {
      name: 'Ghi đè bằng toàn bộ Workspace',
    });
    expect(overwriteProfileBtn).toBeInTheDocument();
    expect(overwriteWsBtn).toBeInTheDocument();

    await user.click(overwriteWsBtn);
    await waitFor(() => expect(saveJsonToR2).toHaveBeenCalledTimes(3));
    expect(saveJsonToR2.mock.calls[2][0]).toBe('manual.json');
    const thirdPayload = validateImportedPayload(saveJsonToR2.mock.calls[2][1]);
    expect(thirdPayload.ok && thirdPayload.kind === 'workspace').toBe(true);
  });

  it('deletes an object only after inline confirmation and refreshes list', async () => {
    const user = userEvent.setup();
    const listObjects = vi
      .fn<R2Client['listObjects']>()
      .mockResolvedValueOnce([
        {
          key: 'profiles/to-delete.json',
          size: 500,
          uploaded: '2026-12-16T03:00:00.000Z',
          kind: 'profile',
        },
      ])
      .mockResolvedValueOnce([]);
    const deleteObjectFromR2 = vi.fn<R2Client['deleteObjectFromR2']>(async () => undefined);
    const client = createMockR2Client({ listObjects, deleteObjectFromR2 });

    renderR2Modal({ config: VALID_R2_CONFIG, client });

    const row = await screen.findByRole('listitem', { name: 'profiles/to-delete.json' });
    await user.click(within(row).getByRole('button', { name: 'Xóa' }));

    // Cancel first
    await user.click(within(row).getByRole('button', { name: 'Hủy' }));
    expect(deleteObjectFromR2).not.toHaveBeenCalled();

    // Confirm delete
    await user.click(within(row).getByRole('button', { name: 'Xóa' }));
    await user.click(within(row).getByRole('button', { name: 'Xác nhận xóa' }));

    await waitFor(() => {
      expect(deleteObjectFromR2).toHaveBeenCalledWith('profiles/to-delete.json');
    });
    expect(
      await screen.findByText(/Chưa có tệp dữ liệu nào trên Bucket R2/i),
    ).toBeInTheDocument();
  });

  it('displays Vietnamese error alert on 401/network failure without altering local workspace state', async () => {
    const user = userEvent.setup();
    const listObjects = vi
      .fn<R2Client['listObjects']>()
      .mockRejectedValueOnce(
        new R2ClientError(
          'Xác thực R2 thất bại (401): Mã SYNC_TOKEN không hợp lệ hoặc chưa được cấu hình.',
          401,
        ),
      )
      .mockResolvedValueOnce([
        {
          key: 'profiles/broken.json',
          size: 400,
          uploaded: '2026-12-16T03:00:00.000Z',
          kind: 'profile',
        },
      ]);

    const loadJsonFromR2 = vi
      .fn<R2Client['loadJsonFromR2']>()
      .mockRejectedValueOnce(
        new R2ClientError(
          'Không thể kết nối tới Cloudflare Worker R2 (lỗi mạng hoặc CORS). Vui lòng kiểm tra cấu hình và kết nối mạng.',
        ),
      );

    const client = createMockR2Client({ listObjects, loadJsonFromR2 });
    const { starter } = renderR2Modal({ config: VALID_R2_CONFIG, client });
    const initialProbe = `1|${starter.id}|Hồ sơ gốc|0`;

    const authAlert = await screen.findByRole('alert');
    expect(authAlert).toHaveTextContent(/401/);
    expect(screen.getByTestId('workspace-probe').textContent).toBe(initialProbe);

    // Retry refresh -> succeeds, then load fails with network error
    await user.click(screen.getByRole('button', { name: /Làm mới/i }));
    const row = await screen.findByRole('listitem', { name: 'profiles/broken.json' });
    await user.click(within(row).getByRole('button', { name: 'Tải về' }));

    const networkAlert = await screen.findByRole('alert');
    expect(networkAlert).toHaveTextContent(/Không thể kết nối tới Cloudflare Worker R2/i);
    expect(screen.getByTestId('workspace-probe').textContent).toBe(initialProbe);
  });

  it('supports unmatched profile overwrite ("Ghi đè hồ sơ hiện tại"), empty key validation, and backdrop close', async () => {
    const user = userEvent.setup();
    const unmatched = createDefaultProfile('Hồ sơ mới từ R2');
    unmatched.semesters = createSampleSemesters();
    const validated = validateImportedPayload(exportProfileJson(unmatched));
    if (!validated.ok) throw new Error('Expected valid payload');

    const client = createMockR2Client({
      listObjects: vi.fn<R2Client['listObjects']>(async () => [
        {
          key: 'profiles/unmatched.json',
          size: 750,
          uploaded: '2026-12-16T03:00:00.000Z',
          kind: 'profile',
        },
      ]),
      loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => ({
        key,
        result: validated,
      })),
    });

    const { onClose, starter } = renderR2Modal({ config: VALID_R2_CONFIG, client });

    // Empty key validation
    const profileInput = await screen.findByLabelText('Tên tệp hồ sơ trên R2');
    await user.clear(profileInput);
    await user.click(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Tên tệp trên R2 không được để trống.',
    );

    // Load unmatched profile and overwrite current active profile
    const row = screen.getByRole('listitem', { name: 'profiles/unmatched.json' });
    await user.click(within(row).getByRole('button', { name: 'Tải về' }));
    await user.click(
      await screen.findByRole('button', { name: 'Ghi đè hồ sơ hiện tại' }),
    );

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('workspace-probe').textContent).toBe(
      `1|${starter.id}|Hồ sơ mới từ R2|2`,
    );

    // Backdrop click closes modal
    const backdrop = screen.getByRole('dialog').parentElement!;
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('calls onClose when clicking the header X button', async () => {
    const user = userEvent.setup();
    const client = createMockR2Client();
    const { onClose } = renderR2Modal({ config: VALID_R2_CONFIG, client });

    await screen.findByText(/Chưa có tệp dữ liệu nào trên Bucket R2/i);
    await user.click(screen.getByRole('button', { name: 'Đóng hộp thoại Cloudflare R2' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('validates unsafe R2 object keys client-side with Vietnamese error messages', async () => {
    const user = userEvent.setup();
    const saveJsonToR2 = vi.fn<R2Client['saveJsonToR2']>();
    const client = createMockR2Client({ saveJsonToR2 });
    renderR2Modal({ config: VALID_R2_CONFIG, client });

    const profileInput = await screen.findByLabelText('Tên tệp hồ sơ trên R2');
    const wsInput = screen.getByLabelText('Tên tệp toàn bộ Workspace trên R2');

    for (const invalidKey of [
      'notes.txt',
      '../secret.json',
      'profiles//dup.json',
      'hồ-sơ.json',
      '/leading.json',
    ]) {
      await user.clear(profileInput);
      await user.type(profileInput, invalidKey);
      await user.click(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' }));

      expect(screen.getByRole('alert')).toHaveTextContent(
        "Tên tệp R2 chỉ dùng chữ không dấu, số, dấu '.', '-', '_', '/' (không chứa '..') và phải kết thúc bằng .json.",
      );
      expect(saveJsonToR2).not.toHaveBeenCalled();
    }

    await user.clear(wsInput);
    await user.type(wsInput, 'bad..name.json');
    await user.click(screen.getByRole('button', { name: 'Lưu toàn bộ lên R2' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Tên tệp R2 chỉ dùng chữ không dấu, số, dấu '.', '-', '_', '/' (không chứa '..') và phải kết thúc bằng .json.",
    );
    expect(saveJsonToR2).not.toHaveBeenCalled();
  });

  it('keeps controls enabled and ignores stale saveJsonToR2 settlement after mid-flight close and re-open', async () => {
    const user = userEvent.setup();
    const pendingSave = createDeferred<R2ObjectInfo>();
    const listObjects = vi
      .fn<R2Client['listObjects']>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          key: 'profiles/fresh.json',
          size: 320,
          uploaded: '2026-12-16T04:00:00.000Z',
          kind: 'profile',
        },
      ]);
    const saveJsonToR2 = vi
      .fn<R2Client['saveJsonToR2']>()
      .mockReturnValueOnce(pendingSave.promise);

    const client = createMockR2Client({ listObjects, saveJsonToR2 });
    const { rerender, onClose, initialWorkspace } = renderR2Modal({
      config: VALID_R2_CONFIG,
      client,
    });

    await screen.findByText(/Chưa có tệp dữ liệu nào trên Bucket R2/i);

    await user.click(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' }));
    expect(saveJsonToR2).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Tên tệp hồ sơ trên R2')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' })).toBeDisabled();

    // Close mid-flight and immediately re-open
    rerender(
      <WorkspaceProvider adapter={createMemoryAdapter()} initialWorkspace={initialWorkspace}>
        <WorkspaceProbe />
        <R2Modal isOpen={false} onClose={onClose} config={VALID_R2_CONFIG} client={client} />
      </WorkspaceProvider>,
    );
    rerender(
      <WorkspaceProvider adapter={createMemoryAdapter()} initialWorkspace={initialWorkspace}>
        <WorkspaceProbe />
        <R2Modal isOpen={true} onClose={onClose} config={VALID_R2_CONFIG} client={client} />
      </WorkspaceProvider>,
    );

    expect(await screen.findByText('profiles/fresh.json')).toBeInTheDocument();
    expect(screen.getByLabelText('Tên tệp hồ sơ trên R2')).toBeEnabled();
    expect(screen.getByLabelText('Tên tệp toàn bộ Workspace trên R2')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' })).toBeEnabled();

    // Stale save settles later -> must be ignored without extra listObjects or status/error
    await act(async () => {
      pendingSave.resolve({
        key: 'profiles/ho-so-goc.json',
        size: 512,
        uploaded: '2026-12-16T04:01:00.000Z',
        kind: 'profile',
      });
      await Promise.resolve();
    });

    expect(listObjects).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' })).toBeEnabled();
  });

  it('keeps controls enabled and ignores stale loadJsonFromR2 settlement after mid-flight close and re-open', async () => {
    const user = userEvent.setup();
    const remoteProfile = createDefaultProfile('Hồ sơ cũ từ phiên trước');
    const validated = validateImportedPayload(exportProfileJson(remoteProfile));
    if (!validated.ok) throw new Error('Expected valid payload');

    const pendingLoad = createDeferred<R2LoadedPayload>();
    const listObjects = vi.fn<R2Client['listObjects']>(async () => [
      {
        key: 'profiles/stale-load.json',
        size: 640,
        uploaded: '2026-12-16T03:00:00.000Z',
        kind: 'profile',
      },
    ]);
    const loadJsonFromR2 = vi
      .fn<R2Client['loadJsonFromR2']>()
      .mockReturnValueOnce(pendingLoad.promise);

    const client = createMockR2Client({ listObjects, loadJsonFromR2 });
    const { rerender, onClose, initialWorkspace } = renderR2Modal({
      config: VALID_R2_CONFIG,
      client,
    });

    const row = await screen.findByRole('listitem', { name: 'profiles/stale-load.json' });
    await user.click(within(row).getByRole('button', { name: 'Tải về' }));
    expect(within(row).getByRole('button', { name: 'Tải về' })).toBeDisabled();

    // Close mid-flight and immediately re-open
    rerender(
      <WorkspaceProvider adapter={createMemoryAdapter()} initialWorkspace={initialWorkspace}>
        <WorkspaceProbe />
        <R2Modal isOpen={false} onClose={onClose} config={VALID_R2_CONFIG} client={client} />
      </WorkspaceProvider>,
    );
    rerender(
      <WorkspaceProvider adapter={createMemoryAdapter()} initialWorkspace={initialWorkspace}>
        <WorkspaceProbe />
        <R2Modal isOpen={true} onClose={onClose} config={VALID_R2_CONFIG} client={client} />
      </WorkspaceProvider>,
    );

    const reopenedRow = await screen.findByRole('listitem', { name: 'profiles/stale-load.json' });
    expect(within(reopenedRow).getByRole('button', { name: 'Tải về' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' })).toBeEnabled();

    // Stale load resolves -> must NOT render preview in re-opened modal
    await act(async () => {
      pendingLoad.resolve({ key: 'profiles/stale-load.json', result: validated });
      await Promise.resolve();
    });

    expect(screen.queryByText(/sẵn sàng nhập/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Hồ sơ cũ từ phiên trước')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(within(reopenedRow).getByRole('button', { name: 'Tải về' })).toBeEnabled();
  });

  it('clears stale loaded preview and reports partial-success error when save succeeds but list refresh fails', async () => {
    const user = userEvent.setup();
    const remoteProfile = createDefaultProfile('Hồ sơ đang xem trước');
    const validated = validateImportedPayload(exportProfileJson(remoteProfile));
    if (!validated.ok) throw new Error('Expected valid payload');

    const listObjects = vi
      .fn<R2Client['listObjects']>()
      .mockResolvedValueOnce([
        {
          key: 'profiles/ho-so-goc.json',
          size: 700,
          uploaded: '2026-12-16T03:00:00.000Z',
          kind: 'profile',
        },
      ])
      .mockRejectedValueOnce(new R2ClientError('Mất kết nối tạm thời'));
    const loadJsonFromR2 = vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => ({
      key,
      result: validated,
    }));
    const saveJsonToR2 = vi.fn<R2Client['saveJsonToR2']>(async (key: string) => ({
      key,
      size: 800,
      uploaded: '2026-12-16T04:00:00.000Z',
      kind: 'profile',
    }));

    const client = createMockR2Client({ listObjects, loadJsonFromR2, saveJsonToR2 });
    renderR2Modal({ config: VALID_R2_CONFIG, client });

    // Load preview for profiles/ho-so-goc.json first
    const row = await screen.findByRole('listitem', { name: 'profiles/ho-so-goc.json' });
    await user.click(within(row).getByRole('button', { name: 'Tải về' }));
    expect(await screen.findByText(/sẵn sàng nhập/i)).toBeInTheDocument();

    // Save over profiles/ho-so-goc.json -> upload succeeds, refresh fails
    await user.click(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' }));
    await user.click(screen.getByRole('button', { name: 'Xác nhận ghi đè' }));

    await waitFor(() => {
      expect(saveJsonToR2).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText(/sẵn sàng nhập/i)).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Đã lưu tệp lên R2, nhưng không làm mới được danh sách: Mất kết nối tạm thời',
    );
  });

  it('notifies r2Sync on manual save, manual load (overwrite vs new), and manual delete (>1 cleanup vs ===1 unlink)', async () => {
    const user = userEvent.setup();
    const p1 = createDefaultProfile('Hồ sơ A');
    p1.semesters = createSampleSemesters();
    const p2 = createDefaultProfile('Hồ sơ B');
    p2.semesters = createSampleSemesters();

    const p2Remote = {
      ...p2,
      name: 'Bạn B từ R2',
    };
    const extraRemote = createDefaultProfile('Hồ sơ Thêm Mới');
    extraRemote.semesters = createSampleSemesters();

    const remoteStore = new Map<string, string>([
      ['profiles/p2-remote.json', exportProfileJson(p2Remote)],
      ['profiles/extra-new.json', exportProfileJson(extraRemote)],
    ]);

    const buildObjects = (): R2ObjectInfo[] =>
      Array.from(remoteStore.entries()).map(([key, text]) => ({
        key,
        size: text.length,
        uploaded: '2026-12-16T08:00:00.000Z',
        kind: 'profile',
      }));

    const client = createMockR2Client({
      listObjects: vi.fn<R2Client['listObjects']>(async () => buildObjects()),
      loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => {
        const text = remoteStore.get(key);
        if (!text) {
          throw new R2ClientError('Not found', 404);
        }
        const parsed = validateImportedPayload(text);
        if (!parsed.ok) {
          throw new R2ClientError('Invalid payload');
        }
        return { key, result: parsed };
      }),
      saveJsonToR2: vi.fn<R2Client['saveJsonToR2']>(async (key: string, jsonText: string) => {
        remoteStore.set(key, jsonText);
        return {
          key,
          size: jsonText.length,
          uploaded: '2026-12-16T08:05:00.000Z',
          kind: 'profile',
        };
      }),
      deleteObjectFromR2: vi.fn<R2Client['deleteObjectFromR2']>(async (key: string) => {
        remoteStore.delete(key);
      }),
    });

    renderR2Modal({
      config: VALID_R2_CONFIG,
      client,
      initialWorkspace: {
        schemaVersion: 1,
        activeProfileId: p1.id,
        profiles: [p1, p2],
      },
    });

    await screen.findByRole('listitem', { name: 'profiles/p2-remote.json' });

    // 1. Manual Save active profile p1 -> binds p1.id in keyByProfileId
    await user.click(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' }));
    await waitFor(() => {
      const map = JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}');
      expect(map[p1.id]).toBe('profiles/ho-so-a.json');
    });

    // 2. Manual Load in 'overwrite' mode for matched p2 -> binds p2.id without overwriting p1.id
    const p2Row = screen.getByRole('listitem', { name: 'profiles/p2-remote.json' });
    await user.click(within(p2Row).getByRole('button', { name: 'Tải về' }));
    await user.click(
      await screen.findByRole('button', { name: 'Ghi đè hồ sơ trùng' }),
    );
    await waitFor(() => {
      const map = JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}');
      expect(map).toEqual({
        [p1.id]: 'profiles/ho-so-a.json',
        [p2.id]: 'profiles/p2-remote.json',
      });
    });

    // 3. Manual Load in 'new' mode -> adds 3rd profile, keeps existing mappings intact
    const extraRow = screen.getByRole('listitem', { name: 'profiles/extra-new.json' });
    await user.click(within(extraRow).getByRole('button', { name: 'Tải về' }));
    await user.click(
      await screen.findByRole('button', { name: 'Thêm thành hồ sơ mới' }),
    );
    expect(screen.getByTestId('workspace-probe').textContent).toMatch(/^3\|/);
    expect(
      JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}'),
    ).toEqual({
      [p1.id]: 'profiles/ho-so-a.json',
      [p2.id]: 'profiles/p2-remote.json',
    });

    // 4. Manual Delete when > 1 profile: deleting mapped key removes p2 locally & clears mapping
    await user.click(within(p2Row).getByRole('button', { name: 'Xóa' }));
    await user.click(within(p2Row).getByRole('button', { name: 'Xác nhận xóa' }));
    await waitFor(() => {
      expect(screen.getByTestId('workspace-probe').textContent).toMatch(/^2\|/);
    });
    expect(
      JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}'),
    ).toEqual({
      [p1.id]: 'profiles/ho-so-a.json',
    });

    // 5. Manual Delete p1 while 2 profiles exist -> removes p1, leaves sole remaining profile active
    const p1Row = screen.getByRole('listitem', { name: 'profiles/ho-so-a.json' });
    await user.click(within(p1Row).getByRole('button', { name: 'Xóa' }));
    await user.click(within(p1Row).getByRole('button', { name: 'Xác nhận xóa' }));
    await waitFor(() => {
      expect(screen.getByTestId('workspace-probe').textContent).toMatch(/^1\|/);
    });
    expect(
      JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}'),
    ).toEqual({});

    // 6. Save sole remaining profile -> mapped, then delete it -> keeps sole profile locally and unlinks key
    const soleProbe = screen.getByTestId('workspace-probe').textContent ?? '';
    const soleId = soleProbe.split('|')[1];

    await user.click(screen.getByRole('button', { name: 'Lưu hồ sơ lên R2' }));
    await waitFor(() => {
      const map = JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}');
      expect(map[soleId]).toBe('profiles/ho-so-them-moi.json');
    });

    const soleRow = await screen.findByRole('listitem', {
      name: 'profiles/ho-so-them-moi.json',
    });
    await user.click(within(soleRow).getByRole('button', { name: 'Xóa' }));
    await user.click(within(soleRow).getByRole('button', { name: 'Xác nhận xóa' }));

    await waitFor(() => {
      expect(
        JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}'),
      ).toEqual({});
    });
    expect(screen.getByTestId('workspace-probe').textContent).toBe(soleProbe);
  });

  it('Regression (Finding 1): importing a peer profile added after startup in "new" mode allocates a distinct R2 key instead of overwriting the peer object', async () => {
    const user = userEvent.setup();
    const starter = createDefaultProfile('Hồ sơ gốc');
    starter.semesters = createSampleSemesters();
    const peerBanC = {
      ...createDefaultProfile('Bạn C'),
      id: 'peer-ban-c',
      semesters: createSampleSemesters(),
    };
    const peerJson = exportProfileJson(peerBanC);

    const remoteFiles = new Map<string, string>([
      ['profiles/ho-so-goc.json', exportProfileJson(starter)],
    ]);

    const saveJsonToR2 = vi.fn<R2Client['saveJsonToR2']>(
      async (key: string, jsonText: string) => {
        remoteFiles.set(key, jsonText);
        return {
          key,
          size: jsonText.length,
          uploaded: '2026-12-16T09:00:00.000Z',
          kind: 'profile',
        };
      },
    );

    const mockR2Client = createMockR2Client({
      listObjects: vi.fn<R2Client['listObjects']>(async () =>
        Array.from(remoteFiles.entries()).map(([key, jsonText]) => ({
          key,
          size: jsonText.length,
          uploaded: '2026-12-16T08:00:00.000Z',
          kind: 'profile',
        })),
      ),
      loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => {
        const text = remoteFiles.get(key);
        if (!text) {
          throw new R2ClientError('Not found', 404);
        }
        const parsed = validateImportedPayload(text);
        if (!parsed.ok) {
          throw new R2ClientError('Invalid payload');
        }
        return { key, result: parsed };
      }),
      saveJsonToR2,
    });

    const initialWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: starter.id,
      profiles: [starter],
    };
    const adapter = createMemoryAdapter();
    const onClose = vi.fn();

    const { rerender } = render(
      <WorkspaceProvider
        adapter={adapter}
        initialWorkspace={initialWorkspace}
        r2Client={mockR2Client}
      >
        <WorkspaceProbe />
        <R2Modal
          isOpen={false}
          onClose={onClose}
          config={VALID_R2_CONFIG}
          client={mockR2Client}
        />
      </WorkspaceProvider>,
    );

    // Wait for initial mount pull to finish before peer adds profiles/ban-c.json
    await waitFor(() => {
      const map = JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}');
      expect(map[starter.id]).toBe('profiles/ho-so-goc.json');
    });

    // Peer uploads profiles/ban-c.json after startup
    remoteFiles.set('profiles/ban-c.json', peerJson);
    saveJsonToR2.mockClear();

    // Open R2Modal, load profiles/ban-c.json, and click "Thêm thành hồ sơ mới"
    rerender(
      <WorkspaceProvider
        adapter={adapter}
        initialWorkspace={initialWorkspace}
        r2Client={mockR2Client}
      >
        <WorkspaceProbe />
        <R2Modal
          isOpen={true}
          onClose={onClose}
          config={VALID_R2_CONFIG}
          client={mockR2Client}
        />
      </WorkspaceProvider>,
    );

    const banCRow = await screen.findByRole('listitem', { name: 'profiles/ban-c.json' });
    await user.click(within(banCRow).getByRole('button', { name: 'Tải về' }));
    await user.click(
      await screen.findByRole('button', { name: 'Thêm thành hồ sơ mới' }),
    );

    await waitFor(() => {
      expect(saveJsonToR2).toHaveBeenCalledTimes(1);
    });

    const uploadedKey = saveJsonToR2.mock.calls[0][0];
    expect(uploadedKey).not.toBe('profiles/ban-c.json');
    expect(uploadedKey).toMatch(/^profiles\/ban-c-[a-z0-9]+\.json$/);
    expect(remoteFiles.get('profiles/ban-c.json')).toBe(peerJson);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Regression (Finding 2): pre-fills profileKey from r2Sync.keyByProfileId on renamed profiles and preserves manual edits while open', async () => {
    const user = userEvent.setup();
    const p1 = {
      ...createDefaultProfile('Tên Ban Đầu'),
      id: 'p-mapped-1',
      semesters: createSampleSemesters(),
    };
    const p2 = {
      ...createDefaultProfile('Hồ sơ Thứ Hai'),
      id: 'p-mapped-2',
      semesters: createSampleSemesters(),
    };

    const remoteFiles = new Map<string, string>([
      ['profiles/custom-ten-cu.json', exportProfileJson(p1)],
      ['profiles/custom-thu-hai.json', exportProfileJson(p2)],
    ]);

    const mockR2Client = createMockR2Client({
      listObjects: vi.fn<R2Client['listObjects']>(async () =>
        Array.from(remoteFiles.entries()).map(([key, jsonText]) => ({
          key,
          size: jsonText.length,
          uploaded: '2026-12-16T08:00:00.000Z',
          kind: 'profile',
        })),
      ),
      loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => {
        const text = remoteFiles.get(key);
        if (!text) {
          throw new R2ClientError('Not found', 404);
        }
        const parsed = validateImportedPayload(text);
        if (!parsed.ok) {
          throw new R2ClientError('Invalid payload');
        }
        return { key, result: parsed };
      }),
      saveJsonToR2: vi.fn<R2Client['saveJsonToR2']>(async (key: string, jsonText: string) => {
        remoteFiles.set(key, jsonText);
        return {
          key,
          size: jsonText.length,
          uploaded: '2026-12-16T09:00:00.000Z',
          kind: 'profile',
        };
      }),
    });

    const initialWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: p1.id,
      profiles: [p1, p2],
    };
    const adapter = createMemoryAdapter();
    const onClose = vi.fn();

    const { rerender } = render(
      <WorkspaceProvider
        adapter={adapter}
        initialWorkspace={initialWorkspace}
        r2Client={mockR2Client}
      >
        <WorkspaceProbe />
        <R2Modal
          isOpen={false}
          onClose={onClose}
          config={VALID_R2_CONFIG}
          client={mockR2Client}
        />
      </WorkspaceProvider>,
    );

    // Wait for initial sync mapping
    await waitFor(() => {
      const map = JSON.parse(screen.getByTestId('r2sync-probe').textContent ?? '{}');
      expect(map[p1.id]).toBe('profiles/custom-ten-cu.json');
      expect(map[p2.id]).toBe('profiles/custom-thu-hai.json');
    });

    // Rename p1 while modal is closed
    await user.click(screen.getByTestId('probe-rename-active'));
    expect(screen.getByTestId('workspace-probe').textContent).toContain('Hồ sơ Đổi Tên Mới');

    // Open R2Modal -> should pre-fill mapped key 'profiles/custom-ten-cu.json', NOT slugified new name
    rerender(
      <WorkspaceProvider
        adapter={adapter}
        initialWorkspace={initialWorkspace}
        r2Client={mockR2Client}
      >
        <WorkspaceProbe />
        <R2Modal
          isOpen={true}
          onClose={onClose}
          config={VALID_R2_CONFIG}
          client={mockR2Client}
        />
      </WorkspaceProvider>,
    );

    const profileKeyInput = await screen.findByLabelText('Tên tệp hồ sơ trên R2');
    expect(profileKeyInput).toHaveValue('profiles/custom-ten-cu.json');

    // Manually edit input while open, then rename active profile -> must NOT overwrite manual edit
    await user.clear(profileKeyInput);
    await user.type(profileKeyInput, 'profiles/user-edited-key.json');
    await user.click(screen.getByTestId('probe-rename-active'));
    expect(profileKeyInput).toHaveValue('profiles/user-edited-key.json');

    // Switching activeProfile.id while open updates input to the new active profile's mapped key
    await user.click(screen.getByTestId('probe-switch-next'));
    expect(profileKeyInput).toHaveValue('profiles/custom-thu-hai.json');

    // Closing and re-opening resets manual edit back to mapped key
    await user.clear(profileKeyInput);
    await user.type(profileKeyInput, 'profiles/temp-unsaved.json');
    rerender(
      <WorkspaceProvider
        adapter={adapter}
        initialWorkspace={initialWorkspace}
        r2Client={mockR2Client}
      >
        <WorkspaceProbe />
        <R2Modal
          isOpen={false}
          onClose={onClose}
          config={VALID_R2_CONFIG}
          client={mockR2Client}
        />
      </WorkspaceProvider>,
    );
    rerender(
      <WorkspaceProvider
        adapter={adapter}
        initialWorkspace={initialWorkspace}
        r2Client={mockR2Client}
      >
        <WorkspaceProbe />
        <R2Modal
          isOpen={true}
          onClose={onClose}
          config={VALID_R2_CONFIG}
          client={mockR2Client}
        />
      </WorkspaceProvider>,
    );

    expect(await screen.findByLabelText('Tên tệp hồ sơ trên R2')).toHaveValue(
      'profiles/custom-thu-hai.json',
    );
  });
});
