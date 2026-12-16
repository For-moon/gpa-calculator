import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, createSampleSemesters } from '../engine/presets';
import type { AppWorkspace } from '../engine/types';
import { exportProfileJson, validateImportedPayload } from '../engine/validation';
import type { StorageAdapter } from '../storage/adapter';
import {
  R2ClientError,
  type R2Client,
  type R2ObjectInfo,
} from '../storage/r2Client';
import { WorkspaceProvider } from '../state/useWorkspaceStore';
import { TopBar } from './TopBar';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderTopBar(opts?: {
  adapter?: StorageAdapter;
  initialWorkspace?: AppWorkspace;
  onOpenR2Modal?: () => void;
  r2Configured?: boolean;
  r2Client?: R2Client | null;
}) {
  const starter = createDefaultProfile('Hồ sơ mặc định');
  const initialWorkspace: AppWorkspace = opts?.initialWorkspace ?? {
    schemaVersion: 1,
    activeProfileId: starter.id,
    profiles: [starter],
  };
  const adapter: StorageAdapter = opts?.adapter ?? {
    loadWorkspace: async () => null,
    saveWorkspace: async () => ({ ok: true }),
  };
  const onOpenScaleModal = vi.fn();
  const onOpenJsonModal = vi.fn();

  render(
    <WorkspaceProvider
      adapter={adapter}
      initialWorkspace={initialWorkspace}
      r2Client={opts?.r2Client}
    >
      <TopBar
        onOpenScaleModal={onOpenScaleModal}
        onOpenJsonModal={onOpenJsonModal}
        onOpenR2Modal={opts?.onOpenR2Modal}
        r2Configured={opts?.r2Configured}
      />
    </WorkspaceProvider>,
  );

  return { onOpenScaleModal, onOpenJsonModal, starter };
}

describe('TopBar', () => {
  it('renders h1 heading, private R2 subtitle, disables delete on last profile, and triggers modal callbacks', async () => {
    const user = userEvent.setup();
    const { onOpenScaleModal, onOpenJsonModal } = renderTopBar();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Tính GPA Đại học',
    );
    expect(
      screen.getByText('Quy đổi hệ 10 → 4 · Bản riêng tư Cloudflare R2'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Cloudflare R2/i }),
    ).not.toBeInTheDocument();

    const deleteBtn = screen.getByRole('button', { name: 'Xóa hồ sơ' });
    expect(deleteBtn).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /Thang điểm/i }));
    expect(onOpenScaleModal).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Xuất \/ Nhập JSON/i }));
    expect(onOpenJsonModal).toHaveBeenCalledTimes(1);
  });

  it('renders Cloudflare R2 button with configuration status badge and invokes onOpenR2Modal', async () => {
    const user = userEvent.setup();
    const onOpenR2Modal = vi.fn();
    renderTopBar({ onOpenR2Modal, r2Configured: false });

    const unconfiguredBtn = screen.getByRole('button', { name: /Cloudflare R2/i });
    expect(unconfiguredBtn).toHaveTextContent('Chưa cấu hình');
    await user.click(unconfiguredBtn);
    expect(onOpenR2Modal).toHaveBeenCalledTimes(1);

    cleanup();
    renderTopBar({ onOpenR2Modal, r2Configured: true });
    const configuredBtn = screen.getByRole('button', { name: /Cloudflare R2/i });
    expect(configuredBtn).toHaveTextContent('Sẵn sàng');
    await user.click(configuredBtn);
    expect(onOpenR2Modal).toHaveBeenCalledTimes(2);
  });

  it('creates, renames, duplicates, switches, and deletes profiles', async () => {
    const user = userEvent.setup();
    renderTopBar();

    // Create new profile
    await user.click(screen.getByRole('button', { name: /\+ Hồ sơ mới/i }));
    const nameInput = screen.getByPlaceholderText(/Công nghệ thông tin/i);
    await user.type(nameInput, 'Hồ sơ Thạc sĩ');
    await user.click(screen.getByRole('button', { name: 'Tạo hồ sơ' }));

    const switcher = screen.getByLabelText('Chọn hồ sơ') as HTMLSelectElement;
    expect(switcher.options).toHaveLength(2);
    expect(switcher.selectedOptions[0].text).toBe('Hồ sơ Thạc sĩ');

    // Delete button now enabled
    const deleteBtn = screen.getByRole('button', { name: 'Xóa hồ sơ' });
    expect(deleteBtn).toBeEnabled();

    // Rename active profile
    await user.click(screen.getByRole('button', { name: 'Đổi tên hồ sơ' }));
    const renameInput = screen.getByPlaceholderText(/Công nghệ thông tin/i);
    await user.clear(renameInput);
    await user.type(renameInput, 'Hồ sơ Sau đại học');
    await user.click(screen.getByRole('button', { name: 'Lưu tên' }));
    expect(switcher.selectedOptions[0].text).toBe('Hồ sơ Sau đại học');

    // Duplicate active profile
    await user.click(screen.getByRole('button', { name: 'Nhân bản hồ sơ' }));
    expect(switcher.options).toHaveLength(3);
    expect(switcher.selectedOptions[0].text).toBe('Hồ sơ Sau đại học (Bản sao)');

    // Delete active profile via inline confirmation
    await user.click(screen.getByRole('button', { name: 'Xóa hồ sơ' }));
    await user.click(screen.getByRole('button', { name: 'Xác nhận xóa' }));
    expect(switcher.options).toHaveLength(2);
  });

  it('displays dismissible storageError alert banner when save fails', async () => {
    const user = userEvent.setup();
    const failingAdapter: StorageAdapter = {
      loadWorkspace: async () => null,
      saveWorkspace: async () => ({
        ok: false,
        error: 'Bộ nhớ trình duyệt đã đầy!',
      }),
    };
    renderTopBar({ adapter: failingAdapter });

    // Trigger mutation to invoke saveWorkspace
    await user.click(screen.getByRole('button', { name: 'Nhân bản hồ sơ' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Bộ nhớ trình duyệt đã đầy!');

    await user.click(
      screen.getByRole('button', { name: 'Đóng thông báo lỗi lưu trữ' }),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('toggles light/dark theme, updates root dataset, and persists preference in localStorage', async () => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    const user = userEvent.setup();
    renderTopBar();

    const toggleBtn = screen.getByRole('button', {
      name: /Chuyển đổi giao diện/i,
    });
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');
    expect(toggleBtn).toHaveTextContent('Giao diện tối');

    await user.click(toggleBtn);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('gpa_calc_theme_v1')).toBe('dark');
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');
    expect(toggleBtn).toHaveTextContent('Giao diện sáng');

    // Re-mounting restores persisted dark mode automatically
    cleanup();
    renderTopBar();
    const remountedBtn = screen.getByRole('button', {
      name: /Chuyển đổi giao diện/i,
    });
    expect(remountedBtn).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.dataset.theme).toBe('dark');

    await user.click(remountedBtn);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('gpa_calc_theme_v1')).toBe('light');

    localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it('renders live R2 sync status badges, Làm mới R2 button, and dismissible/retryable error banner', async () => {
    const user = userEvent.setup();
    const initialListDeferred = createDeferred<R2ObjectInfo[]>();
    const retryListDeferred = createDeferred<R2ObjectInfo[]>();
    const saveDeferred = createDeferred<R2ObjectInfo>();

    const listObjects = vi
      .fn<R2Client['listObjects']>()
      .mockReturnValueOnce(initialListDeferred.promise)
      .mockRejectedValueOnce(new R2ClientError('Lỗi làm mới từ R2'))
      .mockReturnValueOnce(retryListDeferred.promise);

    const saveJsonToR2 = vi
      .fn<R2Client['saveJsonToR2']>()
      .mockReturnValueOnce(saveDeferred.promise);

    const mockR2Client: R2Client = {
      listObjects,
      loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async () => {
        throw new R2ClientError('Not found', 404);
      }),
      saveJsonToR2,
      deleteObjectFromR2: vi.fn<R2Client['deleteObjectFromR2']>(async () => undefined),
    };

    renderTopBar({
      onOpenR2Modal: vi.fn(),
      r2Configured: true,
      r2Client: mockR2Client,
    });

    // While initial pull is in flight: pulling badge + disabled Làm mới R2 button
    const statusPill = await screen.findByRole('status');
    expect(statusPill).toHaveTextContent('Đang tải R2...');
    expect(statusPill).toHaveClass('badge-accent');
    const refreshBtn = screen.getByRole('button', { name: /Làm mới R2/i });
    expect(refreshBtn).toBeDisabled();

    // Resolve initial pull -> synced badge + enabled Làm mới R2 button
    initialListDeferred.resolve([]);
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');
    });
    expect(screen.getByRole('status')).toHaveClass('badge-success');
    expect(refreshBtn).toBeEnabled();

    // Trigger immediate save via duplicateProfile -> saving badge
    await user.click(screen.getByRole('button', { name: 'Nhân bản hồ sơ' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Đang lưu R2...');
    });
    expect(screen.getByRole('status')).toHaveClass('badge-accent');

    // Reject save -> error badge + dismissible/retryable alert banner
    saveDeferred.reject(new R2ClientError('Mất kết nối R2 khi lưu'));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Lỗi đồng bộ R2');
    });
    expect(screen.getByRole('status')).toHaveClass('badge-danger');

    const errorAlert = screen.getByRole('alert');
    expect(errorAlert).toHaveTextContent('Mất kết nối R2 khi lưu');

    // Dismiss alert
    await user.click(
      screen.getByRole('button', { name: 'Đóng thông báo lỗi đồng bộ R2' }),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');

    // Click Làm mới R2 -> calls syncNow(), fails once -> error alert shows Thử lại
    await user.click(refreshBtn);
    await waitFor(() => {
      expect(listObjects).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Lỗi làm mới từ R2',
    );

    // Click Thử lại -> disables Thử lại while pulling -> succeeds and clears error
    const retryBtn = screen.getByRole('button', { name: /Thử lại/i });
    await user.click(retryBtn);
    expect(retryBtn).toBeDisabled();
    retryListDeferred.resolve([]);
    await waitFor(() => {
      expect(listObjects).toHaveBeenCalledTimes(3);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');
  });

  it('shows R2 permanent-delete confirmation notice for synced profiles and local notice otherwise', async () => {
    const user = userEvent.setup();
    const profileA = createDefaultProfile('Bạn An');
    profileA.semesters = createSampleSemesters();
    const profileB = createDefaultProfile('Bạn Bình');
    profileB.semesters = createSampleSemesters();

    const validA = validateImportedPayload(exportProfileJson(profileA));
    const validB = validateImportedPayload(exportProfileJson(profileB));
    if (!validA.ok || !validB.ok) {
      throw new Error('Expected valid profiles');
    }

    const mockR2Client: R2Client = {
      listObjects: vi.fn<R2Client['listObjects']>(async () => [
        {
          key: 'profiles/ban-an.json',
          size: 1000,
          uploaded: '2026-12-16T08:00:00.000Z',
          kind: 'profile',
        },
        {
          key: 'profiles/ban-binh.json',
          size: 1000,
          uploaded: '2026-12-16T08:00:00.000Z',
          kind: 'profile',
        },
      ]),
      loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => ({
        key,
        result: key === 'profiles/ban-an.json' ? validA : validB,
      })),
      saveJsonToR2: vi.fn<R2Client['saveJsonToR2']>(async (key: string) => ({
        key,
        size: 1000,
        uploaded: '2026-12-16T08:00:00.000Z',
        kind: 'profile',
      })),
      deleteObjectFromR2: vi.fn<R2Client['deleteObjectFromR2']>(async () => undefined),
    };

    renderTopBar({
      onOpenR2Modal: vi.fn(),
      r2Configured: true,
      r2Client: mockR2Client,
    });

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');
    });

    await user.click(screen.getByRole('button', { name: 'Xóa hồ sơ' }));
    const confirmRegion = screen.getByRole('region', {
      name: 'Xác nhận xóa hồ sơ',
    });
    expect(confirmRegion).toHaveTextContent(
      'Xóa vĩnh viễn hồ sơ "Bạn An" (bao gồm tệp trên R2)?',
    );

    cleanup();
    localStorage.clear();

    const local1 = createDefaultProfile('Nội bộ 1');
    const local2 = createDefaultProfile('Nội bộ 2');
    renderTopBar({
      initialWorkspace: {
        schemaVersion: 1,
        activeProfileId: local1.id,
        profiles: [local1, local2],
      },
    });

    await user.click(screen.getByRole('button', { name: 'Xóa hồ sơ' }));
    const localConfirm = screen.getByRole('region', {
      name: 'Xác nhận xóa hồ sơ',
    });
    expect(localConfirm).toHaveTextContent(
      'Bạn có chắc chắn muốn xóa hồ sơ Nội bộ 1?',
    );
    expect(localConfirm).not.toHaveTextContent('bao gồm tệp trên R2');
  });
});
