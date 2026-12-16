import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, createSampleSemesters } from './engine/presets';
import type { Profile } from './engine/types';
import { exportProfileJson, validateImportedPayload } from './engine/validation';
import type { StorageAdapter } from './storage/adapter';
import type { R2Client } from './storage/r2Client';
import App from './App';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function createMemoryAdapter(): StorageAdapter {
  return {
    loadWorkspace: async () => null,
    saveWorkspace: async () => ({ ok: true }),
  };
}

describe('App end-to-end dashboard', () => {
  it('renders empty state initially and walks through sample data, reverse target, settings, profile switching, and modals', async () => {
    const user = userEvent.setup();
    render(<App adapter={createMemoryAdapter()} />);

    // Heading and empty-state onboarding
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Tính GPA Đại học',
    );
    expect(screen.getByText('Chưa có học kỳ nào')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /\+ Thêm học kỳ đầu tiên/i }),
    ).toBeInTheDocument();

    // Load sample data
    await user.click(screen.getByRole('button', { name: /Tải dữ liệu mẫu/i }));

    // SummarySidebar displays Cumulative Official GPA (3.27 / 7.94 / 11 TC / 1 non-GPA TC)
    const sidebar = screen.getByRole('complementary', {
      name: /Tổng kết và giả lập GPA/i,
    });
    expect(within(sidebar).getByTestId('official-gpa4')).toHaveTextContent(
      '3.27',
    );
    expect(within(sidebar).getByText(/Hệ 10:\s*7\.94/i)).toBeInTheDocument();
    expect(within(sidebar).getByText(/11 tín chỉ/i)).toBeInTheDocument();
    expect(
      within(sidebar).getByText(/Không tính GPA:\s*1 tín chỉ/i),
    ).toBeInTheDocument();

    // What-If Projected GPA (3.43, +0.16)
    const whatIf = within(sidebar).getByRole('region', {
      name: /Giả lập What-If/i,
    });
    expect(within(whatIf).getByText('3.43')).toBeInTheDocument();
    expect(within(whatIf).getByText('+0.16')).toBeInTheDocument();

    // Switch to Học kỳ 1 tab and check Active Semester GPA in sidebar
    await user.click(screen.getByRole('tab', { name: /Học kỳ 1/i }));
    const activeSemBox = within(sidebar).getByTestId('active-semester-summary');
    expect(activeSemBox).toHaveTextContent('Học kỳ 1');
    expect(activeSemBox).toHaveTextContent('3.27');

    // Switch to Học kỳ 2 tab and expand an incomplete in_progress course to check reverse targets
    await user.click(screen.getByRole('tab', { name: /Học kỳ 2/i }));
    expect(within(sidebar).getByTestId('active-semester-summary')).toHaveTextContent(
      '4.00',
    );

    const ctdlCard = screen.getByRole('article', {
      name: /Môn học Cấu trúc dữ liệu & Giải thuật/i,
    });
    await user.click(
      within(ctdlCard).getByRole('button', {
        name: /^Cấu trúc dữ liệu & Giải thuật/i,
      }),
    );

    const reverseBox = within(ctdlCard).getByRole('region', {
      name: /Mục tiêu điểm thành phần còn lại/i,
    });
    expect(within(reverseBox).getByTestId('reverse-tier-A')).toHaveTextContent(
      '≥ 8.84',
    );

    // Toggle rounding mode in SummarySidebar to 'none' -> reverse target updates to 8.92
    await user.click(
      within(sidebar).getByRole('button', { name: 'Không làm tròn' }),
    );
    expect(within(reverseBox).getByTestId('reverse-tier-A')).toHaveTextContent(
      '≥ 8.92',
    );

    // Toggle back to 1_decimal
    await user.click(
      within(sidebar).getByRole('button', { name: /1 số lẻ/i }),
    );
    expect(within(reverseBox).getByTestId('reverse-tier-A')).toHaveTextContent(
      '≥ 8.84',
    );

    // Toggle retake policy to 'latest' and back to 'highest'
    const latestBtn = within(sidebar).getByRole('button', {
      name: 'Lấy lần gần nhất',
    });
    await user.click(latestBtn);
    expect(latestBtn).toHaveAttribute('aria-pressed', 'true');
    await user.click(
      within(sidebar).getByRole('button', { name: 'Lấy điểm cao nhất' }),
    );

    // Create a new profile via TopBar and switch back
    await user.click(screen.getByRole('button', { name: /\+ Hồ sơ mới/i }));
    await user.type(
      screen.getByPlaceholderText(/Công nghệ thông tin/i),
      'Hồ sơ mới test',
    );
    await user.click(screen.getByRole('button', { name: 'Tạo hồ sơ' }));
    expect(screen.getByText('Chưa có học kỳ nào')).toBeInTheDocument();

    const profileSelect = screen.getByLabelText(
      'Chọn hồ sơ',
    ) as HTMLSelectElement;
    await user.selectOptions(profileSelect, profileSelect.options[0].value);
    expect(within(sidebar).getByTestId('official-gpa4')).toHaveTextContent(
      '3.27',
    );

    // Open ScaleModal and switch preset to A+
    await user.click(screen.getByRole('button', { name: /Thang điểm/i }));
    const scaleDialog = screen.getByRole('dialog');
    await user.click(
      within(scaleDialog).getByRole('button', { name: /Thang có A\+/i }),
    );
    await user.click(
      within(scaleDialog).getByRole('button', { name: 'Lưu thang điểm' }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Under A+ scale, CSDL (8.6) drops from 4.0 (A) to 3.7 (A), so Projected updates from 3.43 to 3.36
    expect(within(sidebar).getByTestId('official-gpa4')).toHaveTextContent(
      '3.27',
    );
    expect(within(whatIf).getByText('3.36')).toBeInTheDocument();

    // Switch back to Tất cả kỳ tab and verify overview summary + TargetSolver
    await user.click(screen.getByRole('tab', { name: /Tất cả kỳ/i }));
    expect(
      within(sidebar).getByTestId('active-semester-summary'),
    ).toHaveTextContent('Tổng quan học kỳ (2 kỳ)');

    const targetInput = within(sidebar).getByLabelText(/GPA mục tiêu/i);
    await user.clear(targetInput);
    await user.type(targetInput, '3.60');
    expect(within(sidebar).getByText(/Cần trung bình ≥/i)).toBeInTheDocument();

    // Open JsonModal and close it
    await user.click(screen.getByRole('button', { name: /Xuất \/ Nhập JSON/i }));
    const jsonDialog = screen.getByRole('dialog');
    expect(
      within(jsonDialog).getByText(/Xuất & Nhập dữ liệu JSON/i),
    ).toBeInTheDocument();
    await user.click(within(jsonDialog).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows unconfigured Cloudflare R2 modal by default and loads remote profile when r2Client is configured', async () => {
    const user = userEvent.setup();
    render(
      <App
        adapter={createMemoryAdapter()}
        r2Config={{
          workerUrl: 'https://YOUR-WORKER.workers.dev',
          syncToken: 'YOUR_SECRET_SYNC_TOKEN',
        }}
      />,
    );

    const unconfiguredBtn = screen.getByRole('button', { name: /Cloudflare R2/i });
    expect(unconfiguredBtn).toHaveTextContent('Chưa cấu hình');
    await user.click(unconfiguredBtn);

    const unconfiguredDialog = screen.getByRole('dialog');
    expect(unconfiguredDialog).toHaveTextContent(/src\/r2\.config\.ts/i);
    expect(unconfiguredDialog).toHaveTextContent(/HUONG_DAN_R2\.md/);
    await user.click(within(unconfiguredDialog).getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    cleanup();

    const remoteProfile = createDefaultProfile('Hồ sơ đồng bộ R2');
    remoteProfile.semesters = createSampleSemesters();
    const validated = validateImportedPayload(exportProfileJson(remoteProfile));
    if (!validated.ok) throw new Error('Expected valid payload');

    const mockClient: R2Client = {
      listObjects: vi.fn<R2Client['listObjects']>(async () => [
        {
          key: 'profiles/dong-bo.json',
          size: 1400,
          uploaded: '2026-12-16T03:00:00.000Z',
          kind: 'profile',
        },
      ]),
      loadJsonFromR2: vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => ({
        key,
        result: validated,
      })),
      saveJsonToR2: vi.fn<R2Client['saveJsonToR2']>(async (key: string) => ({
        key,
        size: 1400,
        uploaded: '2026-12-16T03:00:00.000Z',
        kind: 'profile',
      })),
      deleteObjectFromR2: vi.fn<R2Client['deleteObjectFromR2']>(async () => undefined),
    };

    render(<App adapter={createMemoryAdapter()} r2Client={mockClient} />);

    const readyBtn = screen.getByRole('button', { name: /Cloudflare R2/i });
    expect(readyBtn).toHaveTextContent('Sẵn sàng');
    await user.click(readyBtn);

    const r2Dialog = screen.getByRole('dialog');
    const row = await within(r2Dialog).findByRole('listitem', {
      name: 'profiles/dong-bo.json',
    });
    await user.click(within(row).getByRole('button', { name: 'Tải về' }));
    await user.click(
      await within(r2Dialog).findByRole('button', { name: 'Thêm thành hồ sơ mới' }),
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const profileSelect = screen.getByLabelText('Chọn hồ sơ') as HTMLSelectElement;
    expect(profileSelect.selectedOptions[0].text).toBe('Hồ sơ đồng bộ R2');
  });

  it('auto-loads shared friend profiles on mount without opening R2Modal, auto-saves edits across profiles, and pulls peer updates on Làm mới R2', async () => {
    const user = userEvent.setup();
    const friendA: Profile = {
      ...createDefaultProfile('Bạn An'),
      semesters: createSampleSemesters(),
      updatedAt: '2026-12-16T08:00:00.000Z',
    };
    const friendB: Profile = {
      ...createDefaultProfile('Bạn Bình'),
      updatedAt: '2026-12-16T08:00:00.000Z',
      semesters: [
        {
          id: 'sem-b1',
          name: 'Học kỳ 1 Bình',
          order: 0,
          courses: [
            {
              id: 'course-b1',
              name: 'Giải tích 1',
              credits: 3,
              status: 'completed',
              components: [
                {
                  id: 'comp-b1',
                  name: 'Cuối kỳ',
                  weightPercent: 100,
                  score: 8.5,
                },
              ],
            },
          ],
        },
      ],
    };

    const remoteFiles = new Map<string, string>([
      ['profiles/ban-an.json', exportProfileJson(friendA)],
      ['profiles/ban-binh.json', exportProfileJson(friendB)],
      ['workspace-backup.json', JSON.stringify({ schemaVersion: 1, activeProfileId: friendA.id, profiles: [friendA] })],
    ]);

    const listObjects = vi.fn<R2Client['listObjects']>(async () =>
      Array.from(remoteFiles.entries()).map(([key, jsonText]) => ({
        key,
        size: jsonText.length,
        uploaded: '2026-12-16T08:00:00.000Z',
        kind: key === 'workspace-backup.json' ? 'workspace' : 'profile',
      })),
    );
    const loadJsonFromR2 = vi.fn<R2Client['loadJsonFromR2']>(async (key: string) => {
      const text = remoteFiles.get(key);
      if (!text) {
        throw new Error(`Missing remote key ${key}`);
      }
      const validated = validateImportedPayload(text);
      if (!validated.ok) {
        throw new Error(`Invalid JSON for ${key}`);
      }
      return { key, result: validated };
    });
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

    const mockR2Client: R2Client = {
      listObjects,
      loadJsonFromR2,
      saveJsonToR2,
      deleteObjectFromR2: vi.fn<R2Client['deleteObjectFromR2']>(async (key: string) => {
        remoteFiles.delete(key);
      }),
    };

    render(<App adapter={createMemoryAdapter()} r2Client={mockR2Client} />);

    // Modal is never opened during automatic mount pull
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');
    });

    expect(listObjects).toHaveBeenCalledTimes(1);
    expect(loadJsonFromR2).toHaveBeenCalledWith('profiles/ban-an.json');
    expect(loadJsonFromR2).toHaveBeenCalledWith('profiles/ban-binh.json');
    expect(loadJsonFromR2).not.toHaveBeenCalledWith('workspace-backup.json');

    const profileSelect = screen.getByLabelText('Chọn hồ sơ') as HTMLSelectElement;
    const loadedNames = Array.from(profileSelect.options).map((opt) => opt.text);
    expect(loadedNames).toEqual(['Bạn An', 'Bạn Bình']);

    // Edit Friend A -> auto-saves to profiles/ban-an.json
    const sidebar = screen.getByRole('complementary', {
      name: /Tổng kết và giả lập GPA/i,
    });
    await user.click(
      within(sidebar).getByRole('button', { name: 'Lấy lần gần nhất' }),
    );
    expect(screen.getByRole('status')).toHaveTextContent('Đang lưu R2...');

    await waitFor(
      () => {
        expect(saveJsonToR2).toHaveBeenCalledWith(
          'profiles/ban-an.json',
          expect.stringMatching(/"retakePolicy":\s*"latest"/),
          undefined,
        );
        expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');
      },
      { timeout: 3000 },
    );

    // Switch to Friend B, verify course content, edit -> auto-saves to profiles/ban-binh.json
    await user.selectOptions(profileSelect, friendB.id);
    expect(screen.getByText('Giải tích 1')).toBeInTheDocument();

    await user.click(
      within(sidebar).getByRole('button', { name: 'Không làm tròn' }),
    );
    await waitFor(
      () => {
        expect(saveJsonToR2).toHaveBeenCalledWith(
          'profiles/ban-binh.json',
          expect.stringMatching(/"roundingMode":\s*"none"/),
          undefined,
        );
        expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');
      },
      { timeout: 3000 },
    );

    // Simulate peer editing Friend A remotely on R2, then click Làm mới R2
    const peerUpdatedA: Profile = {
      ...friendA,
      name: 'Bạn An (Peer Update)',
      updatedAt: '2026-12-16T10:00:00.000Z',
    };
    remoteFiles.set('profiles/ban-an.json', exportProfileJson(peerUpdatedA));

    await user.click(screen.getByRole('button', { name: /Làm mới R2/i }));
    await waitFor(() => {
      expect(listObjects).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');
    });

    const updatedNames = Array.from(profileSelect.options).map((opt) => opt.text);
    expect(updatedNames).toEqual(['Bạn An (Peer Update)', 'Bạn Bình']);
  });

  it('constructs an R2Client automatically from configured r2Config prop', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ objects: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(
      <App
        adapter={createMemoryAdapter()}
        r2Config={{
          workerUrl: 'https://gpa-r2-test.workers.dev',
          syncToken: 'secret-token-123',
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Đã đồng bộ R2');
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://gpa-r2-test.workers.dev/api/objects',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer secret-token-123',
        }),
      }),
    );
  });
});
