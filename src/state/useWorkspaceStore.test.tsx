import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultProfile,
  createSampleSemesters,
  DEFAULT_SCALE_VN_A_PLUS,
} from '../engine/presets';
import type { AppWorkspace, Profile } from '../engine/types';
import { exportProfileJson, exportWorkspaceJson } from '../engine/validation';
import type { SaveResult, StorageAdapter } from '../storage/adapter';
import { LocalStorageAdapter, WORKSPACE_STORAGE_KEY } from '../storage/localStorage';
import type { R2Client, R2LoadedPayload, R2ObjectInfo } from '../storage/r2Client';
import { loadR2SyncMeta, saveR2SyncMeta } from '../storage/r2Sync';
import { WorkspaceProvider, useWorkspaceStore } from './useWorkspaceStore';

function createMockAdapter(overrides?: Partial<StorageAdapter>): StorageAdapter & {
  loadWorkspace: ReturnType<typeof vi.fn<() => Promise<AppWorkspace | null>>>;
  saveWorkspace: ReturnType<typeof vi.fn<(workspace: AppWorkspace) => Promise<SaveResult>>>;
} {
  return {
    loadWorkspace: vi.fn<() => Promise<AppWorkspace | null>>().mockResolvedValue(null),
    saveWorkspace: vi
      .fn<(workspace: AppWorkspace) => Promise<SaveResult>>()
      .mockResolvedValue({ ok: true }),
    ...overrides,
  } as StorageAdapter & {
    loadWorkspace: ReturnType<typeof vi.fn<() => Promise<AppWorkspace | null>>>;
    saveWorkspace: ReturnType<typeof vi.fn<(workspace: AppWorkspace) => Promise<SaveResult>>>;
  };
}

function makeWrapper(adapter?: StorageAdapter, initialWorkspace?: AppWorkspace) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <WorkspaceProvider adapter={adapter} initialWorkspace={initialWorkspace}>
        {children}
      </WorkspaceProvider>
    );
  };
}

describe('useWorkspaceStore', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initializes default "Hồ sơ của tôi" when storage is empty and persists mutations via injected adapter', async () => {
    const adapter = createMockAdapter();
    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter),
    });

    expect(result.current.workspace.schemaVersion).toBe(1);
    expect(result.current.workspace.profiles).toHaveLength(1);
    expect(result.current.activeProfile.name).toBe('Hồ sơ của tôi');
    expect(result.current.activeSemesterId).toBe('all');
    expect(result.current.storageError).toBeNull();

    await waitFor(() => {
      expect(adapter.loadWorkspace).toHaveBeenCalledTimes(1);
    });
    // Must not overwrite storage on empty hydration
    expect(adapter.saveWorkspace).not.toHaveBeenCalled();

    const prevUpdatedAt = result.current.activeProfile.updatedAt;
    await new Promise((r) => setTimeout(r, 5));

    act(() => {
      result.current.actions.addSemester('Học kỳ 1');
    });

    expect(result.current.activeProfile.semesters).toHaveLength(1);
    expect(result.current.activeProfile.semesters[0].name).toBe('Học kỳ 1');
    expect(result.current.activeProfile.semesters[0].order).toBe(0);
    expect(result.current.activeProfile.updatedAt >= prevUpdatedAt).toBe(true);

    await waitFor(() => {
      expect(adapter.saveWorkspace).toHaveBeenCalledTimes(1);
    });
    expect(adapter.saveWorkspace.mock.calls[0][0].profiles[0].semesters).toHaveLength(1);
  });

  it('hydrates stored workspace from adapter on mount', async () => {
    const storedProfile = createDefaultProfile('Hồ sơ đã lưu');
    const storedWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: storedProfile.id,
      profiles: [storedProfile],
    };
    const adapter = createMockAdapter({
      loadWorkspace: vi.fn().mockResolvedValue(storedWorkspace),
    });

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter),
    });

    await waitFor(() => {
      expect(result.current.activeProfile.id).toBe(storedProfile.id);
    });
    expect(result.current.activeProfile.name).toBe('Hồ sơ đã lưu');
    expect(adapter.saveWorkspace).not.toHaveBeenCalled();
  });

  it('surfaces saveWorkspace failure into storageError without throwing and supports clearStorageError', async () => {
    const adapter = createMockAdapter({
      saveWorkspace: vi
        .fn()
        .mockResolvedValue({ ok: true })
        .mockResolvedValueOnce({ ok: false, error: 'Bộ nhớ đầy!' }),
    });

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter),
    });

    act(() => {
      result.current.actions.addSemester('HK1');
    });

    await waitFor(() => {
      expect(result.current.storageError).toBe('Bộ nhớ đầy!');
    });

    act(() => {
      result.current.clearStorageError();
    });
    expect(result.current.storageError).toBeNull();

    // Also clears automatically on next successful save
    adapter.saveWorkspace.mockResolvedValueOnce({ ok: false, error: 'Lỗi tạm thời' });
    act(() => {
      result.current.actions.addSemester('HK2');
    });
    await waitFor(() => {
      expect(result.current.storageError).toBe('Lỗi tạm thời');
    });

    act(() => {
      result.current.actions.addSemester('HK3');
    });
    await waitFor(() => {
      expect(result.current.storageError).toBeNull();
    });
  });

  it('deleteProfile refuses to delete when only 1 profile remains; switching/deleting updates activeProfileId and resets activeSemesterId', async () => {
    const p1 = createDefaultProfile('Hồ sơ 1');
    p1.semesters = [
      { id: 'sem-1', name: 'HK1', order: 0, courses: [] },
    ];
    const initial: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: p1.id,
      profiles: [p1],
    };
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, initial),
    });

    act(() => {
      result.current.setActiveSemesterId('sem-1');
    });
    expect(result.current.activeSemesterId).toBe('sem-1');

    let deleted = true;
    act(() => {
      deleted = result.current.actions.deleteProfile(p1.id);
    });
    expect(deleted).toBe(false);
    expect(result.current.workspace.profiles).toHaveLength(1);
    expect(result.current.activeSemesterId).toBe('sem-1');
    expect(adapter.saveWorkspace).not.toHaveBeenCalled();

    // Create second profile -> activates it and resets activeSemesterId
    act(() => {
      result.current.actions.createProfile('Hồ sơ 2');
    });
    expect(result.current.workspace.profiles).toHaveLength(2);
    const p2Id = result.current.activeProfile.id;
    expect(p2Id).not.toBe(p1.id);
    expect(result.current.activeProfile.name).toBe('Hồ sơ 2');
    expect(result.current.activeSemesterId).toBe('all');

    // Switch back to p1, select semester, then switch to p2 -> resets activeSemesterId
    act(() => {
      result.current.actions.switchProfile(p1.id);
    });
    expect(result.current.activeProfile.id).toBe(p1.id);
    act(() => {
      result.current.setActiveSemesterId('sem-1');
    });
    act(() => {
      result.current.actions.switchProfile(p2Id);
    });
    expect(result.current.activeProfile.id).toBe(p2Id);
    expect(result.current.activeSemesterId).toBe('all');

    // Delete active profile (p2) -> moves activeProfileId to p1, resets activeSemesterId, returns true
    act(() => {
      deleted = result.current.actions.deleteProfile(p2Id);
    });
    expect(deleted).toBe(true);
    expect(result.current.workspace.profiles).toHaveLength(1);
    expect(result.current.workspace.activeProfileId).toBe(p1.id);
    expect(result.current.activeSemesterId).toBe('all');
  });

  it('deleteSemester resets activeSemesterId to "all" only when the deleted semester was active', () => {
    const p1 = createDefaultProfile('Hồ sơ 1');
    p1.semesters = [
      { id: 'sem-1', name: 'HK1', order: 0, courses: [] },
      { id: 'sem-2', name: 'HK2', order: 1, courses: [] },
      { id: 'sem-3', name: 'HK3', order: 2, courses: [] },
    ];
    const initial: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: p1.id,
      profiles: [p1],
    };
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, initial),
    });

    act(() => {
      result.current.setActiveSemesterId('sem-2');
    });

    // Deleting a non-active semester keeps activeSemesterId
    act(() => {
      result.current.actions.deleteSemester('sem-1');
    });
    expect(result.current.activeSemesterId).toBe('sem-2');
    expect(result.current.activeProfile.semesters.map((s) => [s.id, s.order])).toEqual([
      ['sem-2', 0],
      ['sem-3', 1],
    ]);

    // Deleting the currently active semester resets activeSemesterId to 'all'
    act(() => {
      result.current.actions.deleteSemester('sem-2');
    });
    expect(result.current.activeSemesterId).toBe('all');
    expect(result.current.activeProfile.semesters.map((s) => [s.id, s.order])).toEqual([
      ['sem-3', 0],
    ]);
  });

  it('moveSemester swaps adjacent semesters and re-indexes order', () => {
    const p1 = createDefaultProfile('Hồ sơ 1');
    p1.semesters = [
      { id: 'sem-a', name: 'HK A', order: 0, courses: [] },
      { id: 'sem-b', name: 'HK B', order: 1, courses: [] },
      { id: 'sem-c', name: 'HK C', order: 2, courses: [] },
    ];
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, {
        schemaVersion: 1,
        activeProfileId: p1.id,
        profiles: [p1],
      }),
    });

    act(() => {
      result.current.actions.moveSemester('sem-b', 'up');
    });
    expect(result.current.activeProfile.semesters.map((s) => [s.id, s.order])).toEqual([
      ['sem-b', 0],
      ['sem-a', 1],
      ['sem-c', 2],
    ]);

    act(() => {
      result.current.actions.moveSemester('sem-b', 'up');
    });
    // Already at top: unchanged
    expect(result.current.activeProfile.semesters.map((s) => s.id)).toEqual([
      'sem-b',
      'sem-a',
      'sem-c',
    ]);

    act(() => {
      result.current.actions.moveSemester('sem-a', 'down');
    });
    expect(result.current.activeProfile.semesters.map((s) => [s.id, s.order])).toEqual([
      ['sem-b', 0],
      ['sem-c', 1],
      ['sem-a', 2],
    ]);
  });

  it('importProfile in "new" mode assigns fresh non-colliding id even when imported profile has an existing id', () => {
    const existing = createDefaultProfile('Hồ sơ gốc');
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, {
        schemaVersion: 1,
        activeProfileId: existing.id,
        profiles: [existing],
      }),
    });

    const imported: Profile = {
      ...createDefaultProfile('Hồ sơ nhập'),
      id: existing.id,
    };

    act(() => {
      result.current.actions.importProfile(imported, 'new');
    });

    expect(result.current.workspace.profiles).toHaveLength(2);
    const created = result.current.workspace.profiles[1];
    expect(created.id).not.toBe(existing.id);
    expect(created.name).toBe('Hồ sơ nhập');
    expect(result.current.workspace.activeProfileId).toBe(created.id);
    expect(result.current.activeSemesterId).toBe('all');
  });

  it('importProfile in "overwrite" mode replaces matching profile (or active profile) and importWorkspace replaces workspace cleanly', () => {
    const p1 = createDefaultProfile('P1');
    const p2 = createDefaultProfile('P2');
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, {
        schemaVersion: 1,
        activeProfileId: p1.id,
        profiles: [p1, p2],
      }),
    });

    const overwriteP2: Profile = {
      ...createDefaultProfile('P2 Đã Ghi Đè'),
      id: p2.id,
    };

    act(() => {
      result.current.actions.importProfile(overwriteP2, 'overwrite');
    });

    expect(result.current.workspace.profiles).toHaveLength(2);
    expect(result.current.workspace.activeProfileId).toBe(p2.id);
    expect(result.current.activeProfile.name).toBe('P2 Đã Ghi Đè');

    // Overwrite when imported.id does not match any existing profile -> overwrites activeProfile (p2)
    const unmatched: Profile = {
      ...createDefaultProfile('Ghi đè active'),
      id: 'non-existent-id',
    };
    act(() => {
      result.current.actions.importProfile(unmatched, 'overwrite');
    });
    expect(result.current.workspace.profiles).toHaveLength(2);
    expect(result.current.workspace.activeProfileId).toBe(p2.id);
    expect(result.current.activeProfile.name).toBe('Ghi đè active');

    // importWorkspace replaces entire workspace and resets activeSemesterId
    const p3 = createDefaultProfile('Workspace mới');
    p3.semesters = [{ id: 'sem-new', name: 'HK mới', order: 0, courses: [] }];
    act(() => {
      result.current.setActiveSemesterId('sem-old');
    });
    act(() => {
      result.current.actions.importWorkspace({
        schemaVersion: 1,
        activeProfileId: p3.id,
        profiles: [p3],
      });
    });

    expect(result.current.workspace.profiles).toHaveLength(1);
    expect(result.current.activeProfile.id).toBe(p3.id);
    expect(result.current.activeSemesterId).toBe('all');
  });

  it('supports course/component CRUD, preset application, grading scale sorting, settings, and loadSampleData', () => {
    const p1 = createDefaultProfile('Sinh viên A');
    p1.semesters = [{ id: 'sem-1', name: 'HK1', order: 0, courses: [] }];
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, {
        schemaVersion: 1,
        activeProfileId: p1.id,
        profiles: [p1],
      }),
    });

    act(() => {
      result.current.actions.addCourse('sem-1', { name: 'Toán rời rạc', credits: 3 });
    });

    const course = result.current.activeProfile.semesters[0].courses[0];
    expect(course.name).toBe('Toán rời rạc');
    expect(course.credits).toBe(3);

    act(() => {
      result.current.actions.updateCourse('sem-1', course.id, { status: 'completed', code: 'IT1000' });
    });
    expect(result.current.activeProfile.semesters[0].courses[0].status).toBe('completed');
    expect(result.current.activeProfile.semesters[0].courses[0].code).toBe('IT1000');

    act(() => {
      result.current.actions.applyComponentPreset('sem-1', course.id, [
        { name: 'Giữa kỳ', weightPercent: 40 },
        { name: 'Cuối kỳ', weightPercent: 60 },
      ]);
    });
    const comps = result.current.activeProfile.semesters[0].courses[0].components;
    expect(comps).toHaveLength(2);
    expect(comps[0].weightPercent).toBe(40);

    act(() => {
      result.current.actions.updateComponent('sem-1', course.id, comps[0].id, { score: 8.5 });
      result.current.actions.addComponent('sem-1', course.id);
    });
    expect(result.current.activeProfile.semesters[0].courses[0].components).toHaveLength(3);
    expect(result.current.activeProfile.semesters[0].courses[0].components[0].score).toBe(8.5);

    const addedCompId = result.current.activeProfile.semesters[0].courses[0].components[2].id;
    act(() => {
      result.current.actions.deleteComponent('sem-1', course.id, addedCompId);
    });
    expect(result.current.activeProfile.semesters[0].courses[0].components).toHaveLength(2);

    act(() => {
      result.current.actions.updateSettings({ roundingMode: '2_decimals', retakePolicy: 'latest' });
    });
    expect(result.current.activeProfile.settings).toEqual({
      roundingMode: '2_decimals',
      retakePolicy: 'latest',
    });

    // updateGradingScale stores tiers sorted descending by minScore10
    const reversed = [...DEFAULT_SCALE_VN_A_PLUS].reverse();
    act(() => {
      result.current.actions.updateGradingScale(reversed);
    });
    const storedScale = result.current.activeProfile.gradingScale;
    expect(storedScale[0].minScore10).toBe(9.0);
    expect(storedScale[storedScale.length - 1].minScore10).toBe(0);

    act(() => {
      result.current.actions.deleteCourse('sem-1', course.id);
    });
    expect(result.current.activeProfile.semesters[0].courses).toHaveLength(0);

    act(() => {
      result.current.setActiveSemesterId('sem-1');
      result.current.actions.loadSampleData();
    });
    expect(result.current.activeProfile.semesters.length).toBeGreaterThanOrEqual(2);
    expect(result.current.activeSemesterId).toBe('all');
  });

  it('generates collision-safe IDs even if crypto.randomUUID returns duplicates or is unavailable', () => {
    const adapter = createMockAdapter();
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(
      '11111111-1111-4111-8111-111111111111',
    );

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter),
    });

    act(() => {
      result.current.actions.createProfile('Hồ sơ 2');
      result.current.actions.createProfile('Hồ sơ 3');
    });

    const ids = result.current.workspace.profiles.map((p) => p.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('supports renameProfile, duplicateProfile (deep clone), renameSemester, and throws outside WorkspaceProvider', () => {
    expect(() => renderHook(() => useWorkspaceStore())).toThrow(
      'useWorkspaceStore must be used within a WorkspaceProvider',
    );

    const p1 = createDefaultProfile('Gốc');
    p1.semesters = [
      {
        id: 'sem-1',
        name: 'HK1',
        order: 0,
        courses: [
          {
            id: 'c1',
            name: 'Môn 1',
            credits: 3,
            status: 'completed',
            components: [{ id: 'comp-1', name: 'CK', weightPercent: 100, score: 8 }],
          },
        ],
      },
    ];
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, {
        schemaVersion: 1,
        activeProfileId: p1.id,
        profiles: [p1],
      }),
    });

    act(() => {
      result.current.actions.renameProfile(p1.id, '  Tên mới  ');
      result.current.actions.renameProfile(p1.id, '   '); // blank ignored
      result.current.actions.renameSemester('sem-1', 'Học kỳ Thu');
    });

    expect(result.current.activeProfile.name).toBe('Tên mới');
    expect(result.current.activeProfile.semesters[0].name).toBe('Học kỳ Thu');

    act(() => {
      result.current.actions.duplicateProfile(p1.id);
    });

    expect(result.current.workspace.profiles).toHaveLength(2);
    expect(result.current.activeProfile.id).not.toBe(p1.id);
    expect(result.current.activeProfile.name).toBe('Tên mới (Bản sao)');
    expect(result.current.activeSemesterId).toBe('all');

    // Mutating duplicated profile does not mutate original profile
    act(() => {
      result.current.actions.updateComponent('sem-1', 'c1', 'comp-1', { score: 9.5 });
    });
    expect(result.current.workspace.profiles[0].semesters[0].courses[0].components[0].score).toBe(8);
    expect(result.current.activeProfile.semesters[0].courses[0].components[0].score).toBe(9.5);
  });

  it('rejects blank names and out-of-range numeric patches so persisted localStorage workspace always reloads cleanly', async () => {
    localStorage.clear();
    const adapter = new LocalStorageAdapter();
    const p1 = createDefaultProfile('Hồ sơ bền vững');
    p1.semesters = [
      {
        id: 'sem-1',
        name: 'HK1',
        order: 0,
        courses: [
          {
            id: 'c1',
            name: 'Giải tích 1',
            credits: 3,
            status: 'completed',
            components: [
              { id: 'comp-1', name: 'Cuối kỳ', weightPercent: 100, score: 8 },
            ],
          },
        ],
      },
    ];

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, {
        schemaVersion: 1,
        activeProfileId: p1.id,
        profiles: [p1],
      }),
    });

    act(() => {
      result.current.actions.updateCourse('sem-1', 'c1', { name: '   ' });
      result.current.actions.updateCourse('sem-1', 'c1', { credits: 0 });
      result.current.actions.updateCourse('sem-1', 'c1', { credits: -3 });
      result.current.actions.updateCourse('sem-1', 'c1', { credits: Number.NaN });
      result.current.actions.updateComponent('sem-1', 'c1', 'comp-1', { name: '' });
      result.current.actions.updateComponent('sem-1', 'c1', 'comp-1', { weightPercent: 120 });
      result.current.actions.updateComponent('sem-1', 'c1', 'comp-1', { weightPercent: -5 });
      result.current.actions.updateComponent('sem-1', 'c1', 'comp-1', { score: 11 });
      result.current.actions.updateComponent('sem-1', 'c1', 'comp-1', { score: -1 });
      result.current.actions.addCourse('sem-1', { name: '   ', credits: -2 });
    });

    const courses = result.current.activeProfile.semesters[0].courses;
    expect(courses[0].name).toBe('Giải tích 1');
    expect(courses[0].credits).toBe(3);
    expect(courses[0].components[0].name).toBe('Cuối kỳ');
    expect(courses[0].components[0].weightPercent).toBe(100);
    expect(courses[0].components[0].score).toBe(8);
    expect(courses[1].name).toBe('Môn học mới');
    expect(courses[1].credits).toBe(3);

    await waitFor(() => {
      expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).not.toBeNull();
    });

    const reloaded = await adapter.loadWorkspace();
    expect(reloaded).not.toBeNull();
    expect(reloaded?.profiles[0].semesters[0].courses[0].name).toBe('Giải tích 1');

    localStorage.clear();
  });

  it('clears orphaned retakeGroupId on sole surviving partner when deleting a course or semester', () => {
    const p1 = createDefaultProfile('Hồ sơ học lại');
    p1.semesters = [
      {
        id: 'sem-1',
        name: 'HK1',
        order: 0,
        courses: [
          {
            id: 'c1',
            name: 'Môn A (Lần 1)',
            retakeGroupId: 'grp-2',
            credits: 3,
            status: 'completed',
            components: [{ id: 'x1', name: 'CK', weightPercent: 100, score: 5 }],
          },
          {
            id: 'c3-1',
            name: 'Môn B (Lần 1)',
            retakeGroupId: 'grp-3',
            credits: 3,
            status: 'completed',
            components: [{ id: 'y1', name: 'CK', weightPercent: 100, score: 5 }],
          },
        ],
      },
      {
        id: 'sem-2',
        name: 'HK2',
        order: 1,
        courses: [
          {
            id: 'c2',
            name: 'Môn A (Lần 2)',
            retakeGroupId: 'grp-2',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'x2', name: 'CK', weightPercent: 100, score: 8 }],
          },
          {
            id: 'c3-2',
            name: 'Môn B (Lần 2)',
            retakeGroupId: 'grp-3',
            credits: 3,
            status: 'completed',
            components: [{ id: 'y2', name: 'CK', weightPercent: 100, score: 6 }],
          },
        ],
      },
      {
        id: 'sem-3',
        name: 'HK3',
        order: 2,
        courses: [
          {
            id: 'c3-3',
            name: 'Môn B (Lần 3)',
            retakeGroupId: 'grp-3',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'y3', name: 'CK', weightPercent: 100, score: 9 }],
          },
        ],
      },
    ];

    const adapter = createMockAdapter();
    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeWrapper(adapter, {
        schemaVersion: 1,
        activeProfileId: p1.id,
        profiles: [p1],
      }),
    });

    // Deleting c2 in sem-2 leaves c1 as sole surviving member of grp-2 -> c1.retakeGroupId cleared
    act(() => {
      result.current.actions.deleteCourse('sem-2', 'c2');
    });
    expect(
      result.current.activeProfile.semesters[0].courses.find((c) => c.id === 'c1')?.retakeGroupId,
    ).toBeUndefined();

    // Deleting sem-1 removes c3-1, leaving c3-2 and c3-3 in grp-3 -> grp-3 stays intact
    act(() => {
      result.current.actions.deleteSemester('sem-1');
    });
    expect(
      result.current.activeProfile.semesters
        .find((s) => s.id === 'sem-2')
        ?.courses.find((c) => c.id === 'c3-2')?.retakeGroupId,
    ).toBe('grp-3');
    expect(
      result.current.activeProfile.semesters
        .find((s) => s.id === 'sem-3')
        ?.courses.find((c) => c.id === 'c3-3')?.retakeGroupId,
    ).toBe('grp-3');

    // Deleting sem-2 removes c3-2, leaving c3-3 as sole surviving member -> c3-3.retakeGroupId cleared
    act(() => {
      result.current.actions.deleteSemester('sem-2');
    });
    expect(
      result.current.activeProfile.semesters
        .find((s) => s.id === 'sem-3')
        ?.courses.find((c) => c.id === 'c3-3')?.retakeGroupId,
    ).toBeUndefined();
  });
});

type MockR2Client = R2Client & {
  listObjects: ReturnType<typeof vi.fn<(prefix?: string) => Promise<R2ObjectInfo[]>>>;
  loadJsonFromR2: ReturnType<typeof vi.fn<(key: string) => Promise<R2LoadedPayload>>>;
  saveJsonToR2: ReturnType<
    typeof vi.fn<
      (
        key: string,
        jsonText: string,
        options?: { keepalive?: boolean },
      ) => Promise<R2ObjectInfo>
    >
  >;
  deleteObjectFromR2: ReturnType<typeof vi.fn<(key: string) => Promise<void>>>;
};

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTestProfile(overrides: Partial<Profile> & { id: string }): Profile {
  const base = createDefaultProfile(overrides.name ?? 'Sinh viên');
  return {
    ...base,
    updatedAt: '2026-12-16T08:00:00.000Z',
    ...overrides,
  };
}

function createMockR2Client(
  initialFiles?: Record<string, { kind: R2ObjectInfo['kind']; jsonText: string; uploaded?: string }>,
): MockR2Client {
  const files = new Map<
    string,
    { kind: R2ObjectInfo['kind']; jsonText: string; uploaded: string }
  >();
  if (initialFiles) {
    for (const [key, entry] of Object.entries(initialFiles)) {
      files.set(key, {
        kind: entry.kind,
        jsonText: entry.jsonText,
        uploaded: entry.uploaded ?? '2026-12-16T08:00:00.000Z',
      });
    }
  }

  return {
    listObjects: vi.fn(async () =>
      Array.from(files.entries()).map(([key, entry]) => ({
        key,
        size: entry.jsonText.length,
        uploaded: entry.uploaded,
        kind: entry.kind,
      })),
    ),
    loadJsonFromR2: vi.fn(async (key: string): Promise<R2LoadedPayload> => {
      const item = files.get(key);
      if (!item) {
        throw new Error(`404 Not Found: ${key}`);
      }
      const parsed = JSON.parse(item.jsonText) as
        | { kind: 'profile'; profile: Profile }
        | { kind: 'workspace'; workspace: AppWorkspace };
      if (parsed.kind === 'workspace') {
        return {
          key,
          result: { ok: true, kind: 'workspace', workspace: parsed.workspace },
        };
      }
      return {
        key,
        result: { ok: true, kind: 'profile', profile: parsed.profile },
      };
    }),
    saveJsonToR2: vi.fn(
      async (
        key: string,
        jsonText: string,
        _options?: { keepalive?: boolean },
      ): Promise<R2ObjectInfo> => {
        const parsed = JSON.parse(jsonText) as { kind?: R2ObjectInfo['kind'] };
        const entry = {
          kind: parsed.kind ?? ('profile' as const),
          jsonText,
          uploaded: '2026-12-16T09:00:00.000Z',
        };
        files.set(key, entry);
        return {
          key,
          size: jsonText.length,
          uploaded: entry.uploaded,
          kind: entry.kind,
        };
      },
    ),
    deleteObjectFromR2: vi.fn(async (key: string) => {
      files.delete(key);
    }),
  };
}

function makeR2Wrapper(options?: {
  adapter?: StorageAdapter;
  initialWorkspace?: AppWorkspace;
  r2Client?: R2Client | null;
}) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <WorkspaceProvider
        adapter={options?.adapter}
        initialWorkspace={options?.initialWorkspace}
        r2Client={options?.r2Client}
      >
        {children}
      </WorkspaceProvider>
    );
  };
}

async function flushAsync() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
  });
}

describe('useWorkspaceStore R2 auto-sync', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('Scenario 1: exposes r2Sync.enabled === false and performs zero network calls when r2Client is omitted or null', async () => {
    const adapter = createMockAdapter();
    const { result: omittedResult } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({ adapter }),
    });

    expect(omittedResult.current.r2Sync.enabled).toBe(false);
    expect(omittedResult.current.r2Sync.status).toBe('idle');
    expect(omittedResult.current.r2Sync.error).toBeNull();
    expect(omittedResult.current.r2Sync.keyByProfileId).toEqual({});

    await act(async () => {
      await omittedResult.current.r2Sync.syncNow();
    });
    expect(omittedResult.current.r2Sync.status).toBe('idle');

    const { result: nullResult } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({ adapter, r2Client: null }),
    });

    expect(nullResult.current.r2Sync.enabled).toBe(false);
    expect(nullResult.current.r2Sync.status).toBe('idle');
    act(() => {
      nullResult.current.actions.addSemester('HK1');
    });
    expect(nullResult.current.activeProfile.semesters).toHaveLength(1);
    expect(nullResult.current.r2Sync.status).toBe('idle');
  });

  it('Scenario 2a: on mount with r2Client, skips kind=workspace (and kind=null workspace payloads), loads friend profiles, and replaces empty starter', async () => {
    vi.useFakeTimers();

    const friendA = makeTestProfile({
      id: 'friend-a',
      name: 'Nguyễn Văn A',
      semesters: createSampleSemesters(),
    });
    const friendB = makeTestProfile({
      id: 'friend-b',
      name: 'Trần Thị B',
      semesters: createSampleSemesters(),
    });
    const workspaceSnapshot: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: friendA.id,
      profiles: [friendA],
    };

    const r2Client = createMockR2Client({
      'workspace-backup.json': {
        kind: 'workspace',
        jsonText: exportWorkspaceJson(workspaceSnapshot),
      },
      'legacy-workspace-null-kind.json': {
        kind: null,
        jsonText: exportWorkspaceJson(workspaceSnapshot),
      },
      'profiles/nguyen-van-a.json': {
        kind: 'profile',
        jsonText: exportProfileJson(friendA),
      },
      'profiles/tran-thi-b.json': {
        kind: null,
        jsonText: exportProfileJson(friendB),
      },
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({ adapter, r2Client }),
    });

    expect(result.current.r2Sync.enabled).toBe(true);

    await flushAsync();
    await flushAsync();

    expect(r2Client.listObjects).toHaveBeenCalledTimes(1);
    // workspace-backup.json had kind === 'workspace', so it must not even be fetched
    expect(r2Client.loadJsonFromR2).not.toHaveBeenCalledWith('workspace-backup.json');
    expect(r2Client.loadJsonFromR2).toHaveBeenCalledWith('legacy-workspace-null-kind.json');
    expect(r2Client.loadJsonFromR2).toHaveBeenCalledWith('profiles/nguyen-van-a.json');
    expect(r2Client.loadJsonFromR2).toHaveBeenCalledWith('profiles/tran-thi-b.json');

    expect(result.current.workspace.profiles.map((p) => p.id)).toEqual([
      'friend-a',
      'friend-b',
    ]);
    expect(
      result.current.workspace.profiles.some((p) => p.name === 'Hồ sơ của tôi'),
    ).toBe(false);
    expect(result.current.r2Sync.keyByProfileId).toEqual({
      'friend-a': 'profiles/nguyen-van-a.json',
      'friend-b': 'profiles/tran-thi-b.json',
    });
    expect(result.current.r2Sync.status).toBe('synced');
    expect(result.current.r2Sync.error).toBeNull();
    expect(adapter.saveWorkspace).toHaveBeenCalledTimes(1);
  });

  it('Scenario 2b: awaits adapter.loadWorkspace(), flushes pendingDeletes & dirtyProfileIds BEFORE listObjects, and flushes newlyQueuedLocalIds', async () => {
    vi.useFakeTimers();

    const callOrder: string[] = [];
    const dirtyLocal = makeTestProfile({
      id: 'local-dirty',
      name: 'Hồ sơ cần đẩy',
      semesters: createSampleSemesters(),
    });
    const localOnly = makeTestProfile({
      id: 'local-only',
      name: 'Hồ sơ mới cục bộ',
      semesters: createSampleSemesters(),
    });
    const remotePeer = makeTestProfile({
      id: 'remote-peer',
      name: 'Bạn học C',
      semesters: createSampleSemesters(),
    });
    const deletedStale = makeTestProfile({
      id: 'deleted-stale',
      name: 'Đã xóa trước đó',
    });

    saveR2SyncMeta({
      keyByProfileId: { 'local-dirty': 'profiles/local-dirty.json' },
      dirtyProfileIds: ['local-dirty'],
      pendingDeletes: [
        { profileId: 'deleted-stale', key: 'profiles/deleted-stale.json' },
      ],
    });

    const adapter = createMockAdapter({
      loadWorkspace: vi.fn(async () => {
        callOrder.push('loadWorkspace');
        return {
          schemaVersion: 1 as const,
          activeProfileId: localOnly.id,
          profiles: [dirtyLocal, localOnly],
        };
      }),
    });

    const r2Client = createMockR2Client({
      'profiles/deleted-stale.json': {
        kind: 'profile',
        jsonText: exportProfileJson(deletedStale),
      },
      'profiles/remote-peer.json': {
        kind: 'profile',
        jsonText: exportProfileJson(remotePeer),
      },
    });

    const origDelete = r2Client.deleteObjectFromR2;
    r2Client.deleteObjectFromR2 = vi.fn(async (key: string) => {
      callOrder.push(`delete:${key}`);
      return origDelete(key);
    });
    const origSave = r2Client.saveJsonToR2;
    r2Client.saveJsonToR2 = vi.fn(async (key: string, jsonText: string, options) => {
      callOrder.push(`save:${key}`);
      return origSave(key, jsonText, options);
    });
    const origList = r2Client.listObjects;
    r2Client.listObjects = vi.fn(async (prefix?: string) => {
      callOrder.push('listObjects');
      return origList(prefix);
    });

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({ adapter, r2Client }),
    });

    await flushAsync();
    await flushAsync();

    expect(callOrder[0]).toBe('loadWorkspace');
    const listIdx = callOrder.indexOf('listObjects');
    const delIdx = callOrder.indexOf('delete:profiles/deleted-stale.json');
    const dirtySaveIdx = callOrder.indexOf('save:profiles/local-dirty.json');
    const localOnlySaveIdx = callOrder.indexOf('save:profiles/ho-so-moi-cuc-bo.json');

    expect(delIdx).toBeGreaterThan(0);
    expect(delIdx).toBeLessThan(listIdx);
    expect(dirtySaveIdx).toBeGreaterThan(0);
    expect(dirtySaveIdx).toBeLessThan(listIdx);
    expect(localOnlySaveIdx).toBeGreaterThan(listIdx);

    expect(result.current.workspace.profiles.map((p) => p.id)).toEqual([
      'local-dirty',
      'local-only',
      'remote-peer',
    ]);
    expect(result.current.workspace.activeProfileId).toBe('local-only');
    expect(loadR2SyncMeta()).toEqual({
      keyByProfileId: {
        'local-dirty': 'profiles/local-dirty.json',
        'local-only': 'profiles/ho-so-moi-cuc-bo.json',
        'remote-peer': 'profiles/remote-peer.json',
      },
      dirtyProfileIds: [],
      pendingDeletes: [],
    });
    expect(result.current.r2Sync.status).toBe('synced');
  });

  it('Scenario 2c: preserves valid profiles and clean local profiles whose remote fetch failed, while surfacing non-blocking warning', async () => {
    vi.useFakeTimers();

    const localClean = makeTestProfile({
      id: 'p-clean',
      name: 'Hồ sơ đã đồng bộ',
      semesters: createSampleSemesters(),
    });
    const remoteValid = makeTestProfile({
      id: 'p-valid',
      name: 'Hồ sơ hợp lệ',
      semesters: createSampleSemesters(),
    });

    saveR2SyncMeta({
      keyByProfileId: { 'p-clean': 'profiles/clean-broken-fetch.json' },
      dirtyProfileIds: [],
      pendingDeletes: [],
    });

    const adapter = createMockAdapter({
      loadWorkspace: vi.fn(async () => ({
        schemaVersion: 1 as const,
        activeProfileId: localClean.id,
        profiles: [localClean],
      })),
    });

    const r2Client = createMockR2Client({
      'profiles/clean-broken-fetch.json': {
        kind: 'profile',
        jsonText: exportProfileJson(localClean),
      },
      'profiles/valid.json': {
        kind: 'profile',
        jsonText: exportProfileJson(remoteValid),
      },
      'profiles/corrupt.json': {
        kind: 'profile',
        jsonText: '{not-valid',
      },
    });
    const origLoad = r2Client.loadJsonFromR2;
    r2Client.loadJsonFromR2 = vi.fn(async (key: string) => {
      if (key === 'profiles/clean-broken-fetch.json') {
        throw new Error('500 Server Error');
      }
      if (key === 'profiles/corrupt.json') {
        throw new Error('Dữ liệu từ R2 không hợp lệ');
      }
      return origLoad(key);
    });

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({ adapter, r2Client }),
    });

    await flushAsync();
    await flushAsync();

    // Both the clean local profile (whose R2 object still exists in listObjects) and remoteValid remain
    expect(result.current.workspace.profiles.map((p) => p.id)).toEqual([
      'p-clean',
      'p-valid',
    ]);
    expect(result.current.r2Sync.status).toBe('error');
    expect(result.current.r2Sync.error).toBeTruthy();

    act(() => {
      result.current.r2Sync.clearError();
    });
    expect(result.current.r2Sync.error).toBeNull();
  });

  it('Scenario 3: debounces edits (500ms) for edited profile only and queues follow-up PUT when edited mid-flight', async () => {
    vi.useFakeTimers();

    const profileA = makeTestProfile({
      id: 'profile-a',
      name: 'Sinh viên A',
      semesters: [{ id: 'sem-1', name: 'HK1', order: 0, courses: [] }],
    });
    const profileB = makeTestProfile({
      id: 'profile-b',
      name: 'Sinh viên B',
      semesters: [{ id: 'sem-b1', name: 'HK1', order: 0, courses: [] }],
    });

    const r2Client = createMockR2Client({
      'profiles/sinh-vien-a.json': {
        kind: 'profile',
        jsonText: exportProfileJson(profileA),
      },
      'profiles/sinh-vien-b.json': {
        kind: 'profile',
        jsonText: exportProfileJson(profileB),
      },
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: profileA.id,
          profiles: [profileA, profileB],
        },
        r2Client,
      }),
    });

    await flushAsync();
    r2Client.saveJsonToR2.mockClear();

    // Edit Profile A twice before 500ms -> should debounce into a single PUT for A only
    act(() => {
      result.current.actions.addSemester('HK2');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(r2Client.saveJsonToR2).not.toHaveBeenCalled();

    act(() => {
      result.current.actions.addSemester('HK3');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(r2Client.saveJsonToR2).not.toHaveBeenCalled();

    const firstPutDeferred = createDeferred<R2ObjectInfo>();
    const secondPutDeferred = createDeferred<R2ObjectInfo>();
    let putCount = 0;
    r2Client.saveJsonToR2.mockImplementation(async (key, jsonText) => {
      putCount += 1;
      if (putCount === 1) {
        return firstPutDeferred.promise;
      }
      if (putCount === 2) {
        return secondPutDeferred.promise;
      }
      return {
        key,
        size: jsonText.length,
        uploaded: '2026-12-16T09:05:00.000Z',
        kind: 'profile',
      };
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    expect(r2Client.saveJsonToR2.mock.calls[0][0]).toBe('profiles/sinh-vien-a.json');
    expect(r2Client.saveJsonToR2.mock.calls[0][1]).toContain('HK3');
    expect(result.current.r2Sync.status).toBe('saving');

    // Edit Profile A again WHILE first PUT is in flight -> must NOT fire concurrent PUT immediately
    act(() => {
      result.current.actions.addSemester('HK4-inflight');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);

    // Resolve first PUT -> follow-up PUT fires immediately with HK4-inflight
    await act(async () => {
      firstPutDeferred.resolve({
        key: 'profiles/sinh-vien-a.json',
        size: 100,
        uploaded: '2026-12-16T09:01:00.000Z',
        kind: 'profile',
      });
      await Promise.resolve();
    });

    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(2);
    expect(r2Client.saveJsonToR2.mock.calls[1][0]).toBe('profiles/sinh-vien-a.json');
    expect(r2Client.saveJsonToR2.mock.calls[1][1]).toContain('HK4-inflight');
    expect(result.current.r2Sync.status).toBe('saving');

    // Profile B was never touched
    expect(
      r2Client.saveJsonToR2.mock.calls.some(
        (call) => call[0] === 'profiles/sinh-vien-b.json',
      ),
    ).toBe(false);

    await act(async () => {
      secondPutDeferred.resolve({
        key: 'profiles/sinh-vien-a.json',
        size: 110,
        uploaded: '2026-12-16T09:02:00.000Z',
        kind: 'profile',
      });
      await Promise.resolve();
    });

    expect(result.current.r2Sync.status).toBe('synced');
    expect(loadR2SyncMeta().dirtyProfileIds).toEqual([]);
  });

  it('Scenario 4: createProfile/duplicateProfile upload immediately with unique keys, renameProfile updates existing key, deleteProfile persists pendingDeletes on error and retries on reload, and pagehide flushes with keepalive', async () => {
    vi.useFakeTimers();

    const p1 = makeTestProfile({
      id: 'p-1',
      name: 'Hồ sơ chuẩn',
      semesters: [{ id: 'sem-1', name: 'HK1', order: 0, courses: [] }],
    });
    const r2Client = createMockR2Client({
      'profiles/ho-so-chuan.json': {
        kind: 'profile',
        jsonText: exportProfileJson(p1),
      },
    });
    const adapter = createMockAdapter();

    const { result, unmount } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: p1.id,
          profiles: [p1],
        },
        r2Client,
      }),
    });

    await flushAsync();
    r2Client.saveJsonToR2.mockClear();

    // createProfile -> immediate upload without waiting 500ms
    act(() => {
      result.current.actions.createProfile('Hồ sơ chuẩn');
    });
    await flushAsync();

    const createdId = result.current.activeProfile.id;
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    const createdKey = r2Client.saveJsonToR2.mock.calls[0][0];
    expect(createdKey).toMatch(/^profiles\/ho-so-chuan-.+\.json$/);
    expect(createdKey).not.toBe('profiles/ho-so-chuan.json');

    // duplicateProfile -> immediate upload with another unique key
    r2Client.saveJsonToR2.mockClear();
    act(() => {
      result.current.actions.duplicateProfile(p1.id);
    });
    await flushAsync();

    const duplicatedId = result.current.activeProfile.id;
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    const duplicatedKey = r2Client.saveJsonToR2.mock.calls[0][0];
    expect(duplicatedKey).not.toBe('profiles/ho-so-chuan.json');
    expect(duplicatedKey).not.toBe(createdKey);

    // renameProfile -> updates existing R2 key after 500ms debounce
    r2Client.saveJsonToR2.mockClear();
    act(() => {
      result.current.actions.renameProfile(p1.id, 'Tên Hoàn Toàn Mới');
    });
    expect(r2Client.saveJsonToR2).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    expect(r2Client.saveJsonToR2.mock.calls[0][0]).toBe('profiles/ho-so-chuan.json');
    expect(r2Client.saveJsonToR2.mock.calls[0][1]).toContain('Tên Hoàn Toàn Mới');

    // visibilitychange (hidden) & pagehide -> flushes pending debounce with keepalive: true
    r2Client.saveJsonToR2.mockClear();
    act(() => {
      result.current.actions.switchProfile(createdId);
      result.current.actions.addSemester('HK Tab Hide');
    });
    expect(r2Client.saveJsonToR2).not.toHaveBeenCalled();

    const visibilitySpy = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    visibilitySpy.mockRestore();
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    expect(r2Client.saveJsonToR2.mock.calls[0][0]).toBe(createdKey);
    expect(r2Client.saveJsonToR2.mock.calls[0][2]).toEqual({ keepalive: true });

    r2Client.saveJsonToR2.mockClear();
    act(() => {
      result.current.actions.addSemester('HK Page Hide');
    });
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      await Promise.resolve();
    });
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    expect(r2Client.saveJsonToR2.mock.calls[0][2]).toEqual({ keepalive: true });

    // deleteProfile when deleteObjectFromR2 fails -> persists pendingDeletes and surfaces error
    r2Client.deleteObjectFromR2.mockRejectedValueOnce(new Error('Network offline'));
    let removed = false;
    await act(async () => {
      removed = result.current.actions.deleteProfile(duplicatedId);
      await Promise.resolve();
    });
    expect(removed).toBe(true);
    expect(result.current.r2Sync.status).toBe('error');
    expect(result.current.r2Sync.error).toContain('Network offline');
    expect(loadR2SyncMeta().pendingDeletes).toEqual([
      { profileId: duplicatedId, key: duplicatedKey },
    ]);

    unmount();

    // Next reload: retries deleteObjectFromR2 BEFORE listObjects, and does NOT resurrect deleted profile
    const persistedWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: p1.id,
      profiles: result.current.workspace.profiles,
    };
    const reloadAdapter = createMockAdapter({
      loadWorkspace: vi.fn(async () => persistedWorkspace),
    });

    const reloadOrder: string[] = [];
    const origDeleteReload = r2Client.deleteObjectFromR2;
    r2Client.deleteObjectFromR2 = vi.fn(async (key: string) => {
      reloadOrder.push(`delete:${key}`);
      return origDeleteReload(key);
    });
    const origListReload = r2Client.listObjects;
    r2Client.listObjects = vi.fn(async (prefix?: string) => {
      reloadOrder.push('listObjects');
      return origListReload(prefix);
    });

    const { result: reloaded } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({ adapter: reloadAdapter, r2Client }),
    });
    await flushAsync();
    await flushAsync();

    expect(reloadOrder[0]).toBe(`delete:${duplicatedKey}`);
    expect(reloadOrder[1]).toBe('listObjects');
    expect(
      reloaded.current.workspace.profiles.some((p) => p.id === duplicatedId),
    ).toBe(false);
    expect(loadR2SyncMeta().pendingDeletes).toEqual([]);
    expect(reloaded.current.r2Sync.status).toBe('synced');
  });

  it('Scenario 5: importWorkspace marks non-empty profiles dirty, preserves matching keyByProfileId without deleting remote peer profiles, and guards overlapping syncNow pulls', async () => {
    vi.useFakeTimers();

    const pKeep = makeTestProfile({
      id: 'p-keep',
      name: 'Hồ sơ giữ key',
      semesters: [{ id: 's1', name: 'HK1', order: 0, courses: [] }],
    });
    const pPeer = makeTestProfile({
      id: 'p-peer',
      name: 'Hồ sơ bạn bè',
      semesters: [{ id: 's2', name: 'HK1', order: 0, courses: [] }],
    });
    const pEmptyImported = makeTestProfile({
      id: 'p-empty',
      name: 'Hồ sơ rỗng',
      semesters: [],
    });

    const r2Client = createMockR2Client({
      'profiles/ho-so-giu-key.json': {
        kind: 'profile',
        jsonText: exportProfileJson(pKeep),
      },
      'profiles/ho-so-ban-be.json': {
        kind: 'profile',
        jsonText: exportProfileJson(pPeer),
      },
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: pKeep.id,
          profiles: [pKeep, pPeer],
        },
        r2Client,
      }),
    });

    await flushAsync();
    r2Client.saveJsonToR2.mockClear();
    r2Client.deleteObjectFromR2.mockClear();

    // importProfile('new') uploads immediately with fresh unique key
    const importedNew = makeTestProfile({
      id: pKeep.id,
      name: 'Nhập mới',
      semesters: [{ id: 's-new', name: 'HK Nhập', order: 0, courses: [] }],
    });
    act(() => {
      result.current.actions.importProfile(importedNew, 'new');
    });
    await flushAsync();
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    expect(r2Client.saveJsonToR2.mock.calls[0][0]).toBe('profiles/nhap-moi.json');

    // importProfile('overwrite') debounces 500ms and overwrites existing key
    r2Client.saveJsonToR2.mockClear();
    act(() => {
      result.current.actions.importProfile(
        makeTestProfile({
          id: pKeep.id,
          name: 'Ghi đè pKeep',
          semesters: [{ id: 's1', name: 'HK1', order: 0, courses: [] }],
        }),
        'overwrite',
      );
    });
    expect(r2Client.saveJsonToR2).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    expect(r2Client.saveJsonToR2.mock.calls[0][0]).toBe('profiles/ho-so-giu-key.json');

    r2Client.saveJsonToR2.mockClear();
    r2Client.deleteObjectFromR2.mockClear();

    const updatedKeep: Profile = {
      ...pKeep,
      name: 'Hồ sơ giữ key (đã khôi phục)',
    };
    act(() => {
      result.current.actions.importWorkspace({
        schemaVersion: 1,
        activeProfileId: updatedKeep.id,
        profiles: [updatedKeep, pEmptyImported],
      });
    });
    await flushAsync();

    // Never deletes remote peer profile pPeer
    expect(r2Client.deleteObjectFromR2).not.toHaveBeenCalled();
    // Preserved key for pKeep and uploaded only non-empty profile (updatedKeep)
    expect(r2Client.saveJsonToR2).toHaveBeenCalledTimes(1);
    expect(r2Client.saveJsonToR2.mock.calls[0][0]).toBe('profiles/ho-so-giu-key.json');
    expect(r2Client.saveJsonToR2.mock.calls[0][1]).toContain(
      'Hồ sơ giữ key (đã khôi phục)',
    );
    expect(result.current.r2Sync.keyByProfileId).toEqual({
      'p-keep': 'profiles/ho-so-giu-key.json',
    });

    // Overlapping syncNow sequence guard: stale pull1 must not overwrite pull2
    const pull1Deferred = createDeferred<R2ObjectInfo[]>();
    const pull2Deferred = createDeferred<R2ObjectInfo[]>();
    let listCall = 0;
    const pull1Profile = makeTestProfile({
      id: 'p-keep',
      name: 'Dữ liệu cũ (pull1)',
      semesters: [{ id: 's1', name: 'HK1', order: 0, courses: [] }],
    });
    const pull2Profile = makeTestProfile({
      id: 'p-keep',
      name: 'Dữ liệu mới nhất (pull2)',
      semesters: [{ id: 's1', name: 'HK1', order: 0, courses: [] }],
    });

    r2Client.listObjects.mockImplementation(async () => {
      listCall += 1;
      return listCall === 1 ? pull1Deferred.promise : pull2Deferred.promise;
    });
    r2Client.loadJsonFromR2.mockImplementation(async (key: string) => {
      if (key === 'profiles/pull1.json') {
        return {
          key,
          result: { ok: true, kind: 'profile', profile: pull1Profile },
        };
      }
      return {
        key,
        result: { ok: true, kind: 'profile', profile: pull2Profile },
      };
    });

    let p1Promise!: Promise<void>;
    let p2Promise!: Promise<void>;
    act(() => {
      p1Promise = result.current.r2Sync.syncNow();
      p2Promise = result.current.r2Sync.syncNow();
    });

    await act(async () => {
      pull2Deferred.resolve([
        {
          key: 'profiles/pull2.json',
          size: 100,
          uploaded: '2026-12-16T10:00:00.000Z',
          kind: 'profile',
        },
      ]);
      await p2Promise;
    });
    expect(result.current.activeProfile.name).toBe('Dữ liệu mới nhất (pull2)');

    // Now stale pull1 resolves late -> ignored!
    await act(async () => {
      pull1Deferred.resolve([
        {
          key: 'profiles/pull1.json',
          size: 100,
          uploaded: '2026-12-16T09:00:00.000Z',
          kind: 'profile',
        },
      ]);
      await p1Promise;
    });
    expect(result.current.activeProfile.name).toBe('Dữ liệu mới nhất (pull2)');
  });

  it('Scenario 6: notifyManualSave, notifyManualLoad, and notifyManualDelete work even when WorkspaceProvider r2Client is null', async () => {
    const p1 = makeTestProfile({
      id: 'p-1',
      name: 'Hồ sơ 1',
      semesters: [{ id: 'sem-1', name: 'HK1', order: 0, courses: [] }],
    });
    const p2 = makeTestProfile({
      id: 'p-2',
      name: 'Hồ sơ 2',
      semesters: [{ id: 'sem-2', name: 'HK2', order: 0, courses: [] }],
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: p1.id,
          profiles: [p1, p2],
        },
        r2Client: null,
      }),
    });

    expect(result.current.r2Sync.enabled).toBe(false);

    // Mutate p1 so it becomes dirty, then notifyManualSave -> binds key & clears dirty
    act(() => {
      result.current.actions.addSemester('HK Mới');
      result.current.r2Sync.notifyManualSave(p1.id, 'profiles/manual-p1.json');
    });

    expect(result.current.r2Sync.keyByProfileId[p1.id]).toBe('profiles/manual-p1.json');
    expect(loadR2SyncMeta().dirtyProfileIds).not.toContain(p1.id);

    // notifyManualLoad in 'overwrite' binds key & clears dirty; 'new' leaves mappings intact
    act(() => {
      result.current.actions.switchProfile(p2.id);
      result.current.actions.addSemester('HK P2');
      result.current.r2Sync.notifyManualLoad(
        'profiles/manual-p2.json',
        p2.id,
        'overwrite',
      );
      result.current.r2Sync.notifyManualLoad('profiles/other.json', 'some-other', 'new');
    });
    expect(result.current.r2Sync.keyByProfileId).toEqual({
      'p-1': 'profiles/manual-p1.json',
      'p-2': 'profiles/manual-p2.json',
    });
    expect(loadR2SyncMeta().dirtyProfileIds).not.toContain(p2.id);

    // notifyManualDelete when profiles.length > 1: removes p2 locally, switches activeProfileId to p1, resets activeSemesterId, persists via adapter
    act(() => {
      result.current.setActiveSemesterId('sem-2');
    });
    expect(result.current.activeSemesterId).toBe('sem-2');

    act(() => {
      result.current.r2Sync.notifyManualDelete('profiles/manual-p2.json');
    });

    expect(result.current.workspace.profiles.map((p) => p.id)).toEqual(['p-1']);
    expect(result.current.workspace.activeProfileId).toBe('p-1');
    expect(result.current.activeSemesterId).toBe('all');
    expect(result.current.r2Sync.keyByProfileId).toEqual({
      'p-1': 'profiles/manual-p1.json',
    });
    await waitFor(() => {
      expect(adapter.saveWorkspace).toHaveBeenCalled();
    });

    // notifyManualDelete when sole profile remains: keeps p1 intact and unlinks key cleanly
    act(() => {
      result.current.r2Sync.notifyManualDelete('profiles/manual-p1.json');
    });

    expect(result.current.workspace.profiles.map((p) => p.id)).toEqual(['p-1']);
    expect(result.current.r2Sync.keyByProfileId).toEqual({});
    expect(loadR2SyncMeta().keyByProfileId).toEqual({});

    // notifyManualLoad('overwrite') with mismatched remote ID binds active profile's ID, not phantom ID
    act(() => {
      result.current.actions.addSemester('HK Dirty Active');
      result.current.r2Sync.notifyManualLoad(
        'profiles/mismatched-remote.json',
        'non-existent-remote-id',
        'overwrite',
      );
    });
    expect(result.current.r2Sync.keyByProfileId).toEqual({
      'p-1': 'profiles/mismatched-remote.json',
    });
    expect(result.current.r2Sync.keyByProfileId['non-existent-remote-id']).toBeUndefined();
    expect(loadR2SyncMeta().dirtyProfileIds).not.toContain('p-1');
  });

  it('Regression (Finding 1a): syncNow() awaits in-flight createProfile and debounced edit PUT before listObjects', async () => {
    vi.useFakeTimers();

    const pBase = makeTestProfile({
      id: 'p-base',
      name: 'Hồ sơ gốc',
      semesters: [{ id: 's1', name: 'HK1', order: 0, courses: [] }],
    });
    const r2Client = createMockR2Client({
      'profiles/ho-so-goc.json': {
        kind: 'profile',
        jsonText: exportProfileJson(pBase),
      },
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: pBase.id,
          profiles: [pBase],
        },
        r2Client,
      }),
    });

    await flushAsync();
    r2Client.saveJsonToR2.mockClear();
    r2Client.listObjects.mockClear();

    const createPutDeferred = createDeferred<R2ObjectInfo>();
    const savedFiles = new Map<string, string>([
      ['profiles/ho-so-goc.json', exportProfileJson(pBase)],
    ]);

    r2Client.saveJsonToR2.mockImplementation(async (key, jsonText) => {
      if (key === 'profiles/ho-so-moi-dang-tai.json') {
        await createPutDeferred.promise;
      }
      savedFiles.set(key, jsonText);
      return {
        key,
        size: jsonText.length,
        uploaded: '2026-12-16T09:30:00.000Z',
        kind: 'profile',
      };
    });
    r2Client.listObjects.mockImplementation(async () =>
      Array.from(savedFiles.entries()).map(([key, jsonText]) => ({
        key,
        size: jsonText.length,
        uploaded: '2026-12-16T09:30:00.000Z',
        kind: 'profile',
      })),
    );
    r2Client.loadJsonFromR2.mockImplementation(async (key) => {
      const text = savedFiles.get(key);
      if (!text) {
        throw new Error(`404: ${key}`);
      }
      const parsed = JSON.parse(text) as { profile: Profile };
      return {
        key,
        result: { ok: true, kind: 'profile', profile: parsed.profile },
      };
    });

    // Trigger createProfile (in-flight PUT), then immediately invoke syncNow()
    act(() => {
      result.current.actions.createProfile('Hồ sơ mới đang tải');
    });
    const createdId = result.current.activeProfile.id;

    let syncPromise!: Promise<void>;
    act(() => {
      syncPromise = result.current.r2Sync.syncNow();
    });
    await flushAsync();

    // listObjects MUST wait for the in-flight createProfile PUT to resolve first
    expect(r2Client.listObjects).not.toHaveBeenCalled();

    await act(async () => {
      createPutDeferred.resolve({
        key: 'profiles/ho-so-moi-dang-tai.json',
        size: 100,
        uploaded: '2026-12-16T09:30:00.000Z',
        kind: 'profile',
      });
      await syncPromise;
    });

    expect(r2Client.listObjects).toHaveBeenCalledTimes(1);
    expect(result.current.workspace.profiles.map((p) => p.id)).toContain(createdId);
    expect(result.current.r2Sync.keyByProfileId[createdId]).toBe(
      'profiles/ho-so-moi-dang-tai.json',
    );
    expect(result.current.r2Sync.status).toBe('synced');

    // Now test syncNow() during an in-flight debounced edit PUT on pBase
    r2Client.listObjects.mockClear();
    const editPutDeferred = createDeferred<R2ObjectInfo>();
    r2Client.saveJsonToR2.mockImplementationOnce(async (key, jsonText) => {
      await editPutDeferred.promise;
      savedFiles.set(key, jsonText);
      return {
        key,
        size: jsonText.length,
        uploaded: '2026-12-16T09:31:00.000Z',
        kind: 'profile',
      };
    });

    act(() => {
      result.current.actions.switchProfile(pBase.id);
      result.current.actions.addSemester('HK InFlight Edit');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(r2Client.saveJsonToR2).toHaveBeenCalledWith(
      'profiles/ho-so-goc.json',
      expect.stringContaining('HK InFlight Edit'),
      undefined,
    );

    let syncEditPromise!: Promise<void>;
    act(() => {
      syncEditPromise = result.current.r2Sync.syncNow();
    });
    await flushAsync();
    expect(r2Client.listObjects).not.toHaveBeenCalled();

    await act(async () => {
      editPutDeferred.resolve({
        key: 'profiles/ho-so-goc.json',
        size: 100,
        uploaded: '2026-12-16T09:31:00.000Z',
        kind: 'profile',
      });
      await syncEditPromise;
    });

    expect(r2Client.listObjects).toHaveBeenCalledTimes(1);
    expect(
      result.current.workspace.profiles
        .find((p) => p.id === pBase.id)
        ?.semesters.some((s) => s.name === 'HK InFlight Edit'),
    ).toBe(true);
    expect(result.current.r2Sync.status).toBe('synced');
  });

  it('Regression (Finding 1b): preserves mid-pull createProfile/edit and prevents mid-pull deleteProfile from resurrecting', async () => {
    vi.useFakeTimers();

    const pKeep = makeTestProfile({
      id: 'p-keep',
      name: 'Hồ sơ giữ',
      semesters: [{ id: 's1', name: 'HK1', order: 0, courses: [] }],
    });
    const pDelete = makeTestProfile({
      id: 'p-delete',
      name: 'Hồ sơ sắp xóa',
      semesters: [{ id: 's2', name: 'HK1', order: 0, courses: [] }],
    });

    const r2Client = createMockR2Client({
      'profiles/keep.json': {
        kind: 'profile',
        jsonText: exportProfileJson(pKeep),
      },
      'profiles/delete.json': {
        kind: 'profile',
        jsonText: exportProfileJson(pDelete),
      },
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: pKeep.id,
          profiles: [pKeep, pDelete],
        },
        r2Client,
      }),
    });

    await flushAsync();

    // Start a pull where loadJsonFromR2 pauses mid-flight
    const loadKeepDeferred = createDeferred<R2LoadedPayload>();
    const loadDeleteDeferred = createDeferred<R2LoadedPayload>();
    r2Client.loadJsonFromR2.mockImplementation(async (key) => {
      if (key === 'profiles/keep.json') {
        return loadKeepDeferred.promise;
      }
      return loadDeleteDeferred.promise;
    });

    let pullPromise!: Promise<void>;
    act(() => {
      pullPromise = result.current.r2Sync.syncNow();
    });
    await flushAsync();

    // Mid-pull: delete pDelete (and its R2 delete finishes immediately) + edit pKeep + create pNew (and its R2 save finishes immediately)
    await act(async () => {
      result.current.actions.deleteProfile(pDelete.id);
      result.current.actions.switchProfile(pKeep.id);
      result.current.actions.addSemester('HK MidPull');
      result.current.actions.createProfile('Hồ sơ MidPull');
      await Promise.resolve();
      await Promise.resolve();
    });
    const createdMidPullId = result.current.activeProfile.id;
    expect(createdMidPullId).not.toBe(pKeep.id);

    // Now stale loadJsonFromR2 results arrive (containing deleted pDelete and older pKeep, without pNew)
    await act(async () => {
      loadKeepDeferred.resolve({
        key: 'profiles/keep.json',
        result: { ok: true, kind: 'profile', profile: pKeep },
      });
      loadDeleteDeferred.resolve({
        key: 'profiles/delete.json',
        result: { ok: true, kind: 'profile', profile: pDelete },
      });
      await pullPromise;
    });

    const ids = result.current.workspace.profiles.map((p) => p.id);
    expect(ids).not.toContain(pDelete.id);
    expect(ids).toContain(pKeep.id);
    expect(ids).toContain(createdMidPullId);
    expect(
      result.current.workspace.profiles
        .find((p) => p.id === pKeep.id)
        ?.semesters.some((s) => s.name === 'HK MidPull'),
    ).toBe(true);
    expect(result.current.r2Sync.keyByProfileId[createdMidPullId]).toBe(
      'profiles/ho-so-midpull.json',
    );
    expect(loadR2SyncMeta().dirtyProfileIds).toEqual([pKeep.id]);
  });

  it('Regression (Finding 2): deleteProfile during in-flight saveJsonToR2 handles cleanup success, cleanup failure pendingDeletes, and notifyManualDelete clears saving status', async () => {
    vi.useFakeTimers();

    const p1 = makeTestProfile({
      id: 'p-1',
      name: 'Hồ sơ 1',
      semesters: [{ id: 's1', name: 'HK1', order: 0, courses: [] }],
    });
    const p2 = makeTestProfile({
      id: 'p-2',
      name: 'Hồ sơ 2',
      semesters: [{ id: 's2', name: 'HK1', order: 0, courses: [] }],
    });
    const p3 = makeTestProfile({
      id: 'p-3',
      name: 'Hồ sơ 3',
      semesters: [{ id: 's3', name: 'HK1', order: 0, courses: [] }],
    });

    const r2Client = createMockR2Client({
      'profiles/p1.json': { kind: 'profile', jsonText: exportProfileJson(p1) },
      'profiles/p2.json': { kind: 'profile', jsonText: exportProfileJson(p2) },
      'profiles/p3.json': { kind: 'profile', jsonText: exportProfileJson(p3) },
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: p1.id,
          profiles: [p1, p2, p3],
        },
        r2Client,
      }),
    });

    await flushAsync();
    r2Client.saveJsonToR2.mockClear();
    r2Client.deleteObjectFromR2.mockClear();

    // Case A: p2 saveJsonToR2 in flight -> deleteProfile(p2) -> initial delete resolves first -> save resolves -> cleanup delete succeeds -> status synced
    const saveP2Deferred = createDeferred<R2ObjectInfo>();
    r2Client.saveJsonToR2.mockImplementationOnce(async () => saveP2Deferred.promise);

    act(() => {
      result.current.actions.switchProfile(p2.id);
      result.current.actions.addSemester('HK P2 Flight');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.r2Sync.status).toBe('saving');

    await act(async () => {
      result.current.actions.deleteProfile(p2.id);
      await Promise.resolve();
    });
    expect(r2Client.deleteObjectFromR2).toHaveBeenCalledTimes(1);
    expect(r2Client.deleteObjectFromR2).toHaveBeenCalledWith('profiles/p2.json');
    expect(loadR2SyncMeta().pendingDeletes).toEqual([]);
    // Still saving because saveP2Deferred hasn't resolved yet
    expect(result.current.r2Sync.status).toBe('saving');

    await act(async () => {
      saveP2Deferred.resolve({
        key: 'profiles/p2.json',
        size: 100,
        uploaded: '2026-12-16T09:40:00.000Z',
        kind: 'profile',
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(r2Client.deleteObjectFromR2).toHaveBeenCalledTimes(2);
    expect(loadR2SyncMeta().pendingDeletes).toEqual([]);
    expect(result.current.r2Sync.status).toBe('synced');

    // Case B: p3 saveJsonToR2 in flight -> deleteProfile(p3) -> initial delete resolves first -> save resolves -> cleanup delete FAILS -> pendingDeletes restored & status error
    r2Client.deleteObjectFromR2.mockClear();
    const saveP3Deferred = createDeferred<R2ObjectInfo>();
    r2Client.saveJsonToR2.mockImplementationOnce(async () => saveP3Deferred.promise);

    act(() => {
      result.current.actions.switchProfile(p3.id);
      result.current.actions.addSemester('HK P3 Flight');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    await act(async () => {
      result.current.actions.deleteProfile(p3.id);
      await Promise.resolve();
    });
    expect(r2Client.deleteObjectFromR2).toHaveBeenCalledTimes(1);

    r2Client.deleteObjectFromR2.mockRejectedValueOnce(
      new Error('Cleanup delete failed'),
    );
    await act(async () => {
      saveP3Deferred.resolve({
        key: 'profiles/p3.json',
        size: 100,
        uploaded: '2026-12-16T09:41:00.000Z',
        kind: 'profile',
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.r2Sync.status).toBe('error');
    expect(result.current.r2Sync.error).toContain('Cleanup delete failed');
    expect(loadR2SyncMeta().pendingDeletes).toEqual([
      { profileId: p3.id, key: 'profiles/p3.json' },
    ]);
  });

  it('Regression (Finding 2 Case C): notifyManualDelete cancels pending debounce timer and settles status back to synced when no other pending work remains', async () => {
    vi.useFakeTimers();

    const p1 = makeTestProfile({
      id: 'p-1',
      name: 'Hồ sơ 1',
      semesters: [{ id: 's1', name: 'HK1', order: 0, courses: [] }],
    });
    const r2Client = createMockR2Client({
      'profiles/p1.json': { kind: 'profile', jsonText: exportProfileJson(p1) },
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: p1.id,
          profiles: [p1],
        },
        r2Client,
      }),
    });

    await flushAsync();
    expect(result.current.r2Sync.status).toBe('synced');

    act(() => {
      result.current.actions.addSemester('HK Pending Manual Delete');
    });
    expect(result.current.r2Sync.status).toBe('saving');

    act(() => {
      result.current.r2Sync.notifyManualDelete('profiles/p1.json');
    });
    expect(result.current.r2Sync.status).toBe('synced');
  });

  it('Regression (Minor #4): failed Profile A save is not masked as synced or cleared by editing/saving Profile B', async () => {
    vi.useFakeTimers();

    const pA = makeTestProfile({
      id: 'p-a',
      name: 'Hồ sơ A',
      semesters: [{ id: 's-a', name: 'HK1', order: 0, courses: [] }],
    });
    const pB = makeTestProfile({
      id: 'p-b',
      name: 'Hồ sơ B',
      semesters: [{ id: 's-b', name: 'HK1', order: 0, courses: [] }],
    });

    const r2Client = createMockR2Client({
      'profiles/pa.json': { kind: 'profile', jsonText: exportProfileJson(pA) },
      'profiles/pb.json': { kind: 'profile', jsonText: exportProfileJson(pB) },
    });
    const adapter = createMockAdapter();

    const { result } = renderHook(() => useWorkspaceStore(), {
      wrapper: makeR2Wrapper({
        adapter,
        initialWorkspace: {
          schemaVersion: 1,
          activeProfileId: pA.id,
          profiles: [pA, pB],
        },
        r2Client,
      }),
    });

    await flushAsync();
    expect(result.current.r2Sync.status).toBe('synced');
    expect(result.current.r2Sync.error).toBeNull();

    // Fail Profile A save
    let shouldFailA = true;
    r2Client.saveJsonToR2.mockImplementation(async (key, jsonText) => {
      if (key === 'profiles/pa.json' && shouldFailA) {
        throw new Error('Lỗi lưu hồ sơ A');
      }
      return {
        key,
        size: jsonText.length,
        uploaded: '2026-12-16T09:05:00.000Z',
        kind: 'profile',
      };
    });

    act(() => {
      result.current.actions.addSemester('HK A Lỗi');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(result.current.r2Sync.status).toBe('error');
    expect(result.current.r2Sync.error).toBe('Lỗi lưu hồ sơ A');
    expect(loadR2SyncMeta().dirtyProfileIds).toEqual([pA.id]);

    // Switch to Profile B and edit/save Profile B -> succeeds, but MUST NOT mask Profile A's error
    act(() => {
      result.current.actions.switchProfile(pB.id);
      result.current.actions.addSemester('HK B Thành công');
    });
    expect(result.current.r2Sync.status).toBe('error');
    expect(result.current.r2Sync.error).toBe('Lỗi lưu hồ sơ A');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(r2Client.saveJsonToR2).toHaveBeenCalledWith(
      'profiles/pb.json',
      expect.stringContaining('HK B Thành công'),
      undefined,
    );
    expect(loadR2SyncMeta().dirtyProfileIds).toEqual([pA.id]);
    expect(result.current.r2Sync.status).toBe('error');
    expect(result.current.r2Sync.error).toBe('Lỗi lưu hồ sơ A');

    // Recover Profile A by letting its save succeed -> clears error and sets status to 'synced'
    shouldFailA = false;
    act(() => {
      result.current.actions.switchProfile(pA.id);
      result.current.actions.addSemester('HK A Phục hồi');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(loadR2SyncMeta().dirtyProfileIds).toEqual([]);
    expect(result.current.r2Sync.status).toBe('synced');
    expect(result.current.r2Sync.error).toBeNull();
  });
});
