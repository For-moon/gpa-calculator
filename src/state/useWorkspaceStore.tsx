import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  cloneGradingScale,
  COMPONENT_TEMPLATES,
  createDefaultProfile,
  createSampleSemesters,
} from '../engine/presets';
import type {
  AppWorkspace,
  Course,
  GradeComponent,
  GradeScaleTier,
  Profile,
  ProfileSettings,
  Semester,
} from '../engine/types';
import { sanitizeProfile, sanitizeWorkspace } from '../engine/validation';
import type { StorageAdapter } from '../storage/adapter';
import { LocalStorageAdapter } from '../storage/localStorage';
import type { R2Client } from '../storage/r2Client';
import {
  useR2WorkspaceSync,
  type R2SyncContextValue,
  type R2SyncStatus,
} from './useR2WorkspaceSync';

export type { R2SyncContextValue, R2SyncStatus };

let fallbackIdCounter = 0;

function createUniqueId(prefix: string, existingIds?: Set<string>): string {
  const base =
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? `${prefix}-${globalThis.crypto.randomUUID()}`
      : `${prefix}-${Date.now().toString(36)}-${++fallbackIdCounter}`;

  if (!existingIds || !existingIds.has(base)) {
    return base;
  }

  let candidate = `${base}-${++fallbackIdCounter}`;
  while (existingIds.has(candidate)) {
    candidate = `${base}-${++fallbackIdCounter}`;
  }
  return candidate;
}

function getActiveProfile(workspace: AppWorkspace): Profile {
  return (
    workspace.profiles.find((p) => p.id === workspace.activeProfileId) ??
    workspace.profiles[0]
  );
}

function collectProfileCourseIds(profile: Profile): Set<string> {
  const ids = new Set<string>();
  for (const semester of profile.semesters) {
    for (const course of semester.courses) {
      ids.add(course.id);
    }
  }
  return ids;
}

function collectProfileComponentIds(profile: Profile): Set<string> {
  const ids = new Set<string>();
  for (const semester of profile.semesters) {
    for (const course of semester.courses) {
      for (const comp of course.components) {
        ids.add(comp.id);
      }
    }
  }
  return ids;
}

function clearOrphanRetakeGroups(
  semesters: Semester[],
  affectedGroupIds: Set<string>,
): Semester[] {
  if (affectedGroupIds.size === 0) {
    return semesters;
  }

  const groupCounts = new Map<string, number>();
  for (const semester of semesters) {
    for (const course of semester.courses) {
      const groupId = course.retakeGroupId?.trim();
      if (groupId && affectedGroupIds.has(groupId)) {
        groupCounts.set(groupId, (groupCounts.get(groupId) ?? 0) + 1);
      }
    }
  }

  const orphanGroups = new Set<string>();
  for (const [groupId, count] of groupCounts) {
    if (count === 1) {
      orphanGroups.add(groupId);
    }
  }

  if (orphanGroups.size === 0) {
    return semesters;
  }

  return semesters.map((semester) => ({
    ...semester,
    courses: semester.courses.map((course) => {
      const groupId = course.retakeGroupId?.trim();
      if (!groupId || !orphanGroups.has(groupId)) {
        return course;
      }
      const { retakeGroupId: _removed, ...rest } = course;
      return rest;
    }),
  }));
}

function createInitialWorkspace(initialWorkspace?: AppWorkspace): AppWorkspace {
  if (initialWorkspace && initialWorkspace.profiles.length > 0) {
    return initialWorkspace;
  }
  const starter = createDefaultProfile('Hồ sơ của tôi');
  return {
    schemaVersion: 1,
    activeProfileId: starter.id,
    profiles: [starter],
  };
}

export type WorkspaceActions = {
  createProfile: (name: string) => void;
  switchProfile: (id: string) => void;
  renameProfile: (id: string, name: string) => void;
  duplicateProfile: (id: string) => void;
  deleteProfile: (id: string) => boolean;
  updateSettings: (patch: Partial<ProfileSettings>) => void;
  updateGradingScale: (tiers: GradeScaleTier[]) => void;
  loadSampleData: () => void;
  addSemester: (name: string) => void;
  renameSemester: (id: string, name: string) => void;
  moveSemester: (id: string, direction: 'up' | 'down') => void;
  deleteSemester: (id: string) => void;
  addCourse: (semesterId: string, initial?: Partial<Course>) => void;
  updateCourse: (
    semesterId: string,
    courseId: string,
    patch: Partial<Course>,
  ) => void;
  deleteCourse: (semesterId: string, courseId: string) => void;
  addComponent: (semesterId: string, courseId: string) => void;
  updateComponent: (
    semesterId: string,
    courseId: string,
    compId: string,
    patch: Partial<GradeComponent>,
  ) => void;
  deleteComponent: (
    semesterId: string,
    courseId: string,
    compId: string,
  ) => void;
  applyComponentPreset: (
    semesterId: string,
    courseId: string,
    weights: Array<{ name: string; weightPercent: number }>,
  ) => void;
  importProfile: (profile: Profile, mode: 'new' | 'overwrite') => void;
  importWorkspace: (workspace: AppWorkspace) => void;
};

export type WorkspaceStoreValue = {
  workspace: AppWorkspace;
  activeProfile: Profile;
  activeSemesterId: string;
  setActiveSemesterId: (id: string) => void;
  storageError: string | null;
  clearStorageError: () => void;
  actions: WorkspaceActions;
  r2Sync: R2SyncContextValue;
};

export type WorkspaceProviderProps = {
  children: React.ReactNode;
  adapter?: StorageAdapter;
  initialWorkspace?: AppWorkspace;
  r2Client?: R2Client | null;
};

const WorkspaceContext = createContext<WorkspaceStoreValue | null>(null);

/**
 * Provides reactive workspace state, persistence through StorageAdapter,
 * automatic multi-profile R2 sync coordination, and safe CRUD/import actions.
 */
export function WorkspaceProvider({
  children,
  adapter,
  initialWorkspace,
  r2Client,
}: WorkspaceProviderProps) {
  const resolvedAdapter = useMemo(
    () => adapter ?? new LocalStorageAdapter(),
    [adapter],
  );
  const resolvedR2Client = r2Client ?? null;

  const [workspace, setWorkspace] = useState<AppWorkspace>(() =>
    createInitialWorkspace(initialWorkspace),
  );
  const [activeSemesterId, setActiveSemesterIdState] = useState<string>('all');
  const [storageError, setStorageError] = useState<string | null>(null);

  // Refs prevent stale closures across back-to-back synchronous action calls
  // and guard against out-of-order async hydration completions.
  const workspaceRef = useRef<AppWorkspace>(workspace);
  const activeSemesterIdRef = useRef<string>(activeSemesterId);
  const hasUserMutatedRef = useRef(false);
  const saveSeqRef = useRef(0);
  const localHydrationPromiseRef = useRef<Promise<void> | null>(null);

  const setActiveSemesterId = useCallback((id: string) => {
    activeSemesterIdRef.current = id;
    setActiveSemesterIdState(id);
  }, []);

  const clearStorageError = useCallback(() => {
    setStorageError(null);
  }, []);

  const persistWorkspace = useCallback(
    (next: AppWorkspace) => {
      const seq = ++saveSeqRef.current;
      void Promise.resolve(resolvedAdapter.saveWorkspace(next))
        .then((result) => {
          if (seq !== saveSeqRef.current) {
            return;
          }
          setStorageError(result.ok ? null : result.error);
        })
        .catch((err: unknown) => {
          if (seq !== saveSeqRef.current) {
            return;
          }
          setStorageError(
            err instanceof Error && err.message
              ? err.message
              : 'Không thể lưu dữ liệu vào bộ nhớ.',
          );
        });
    },
    [resolvedAdapter],
  );

  const commitWorkspace = useCallback(
    (next: AppWorkspace, options?: { markUserMutated?: boolean }) => {
      if (options?.markUserMutated !== false) {
        hasUserMutatedRef.current = true;
      }
      workspaceRef.current = next;
      setWorkspace(next);
      persistWorkspace(next);
    },
    [persistWorkspace],
  );

  // Declared before useR2WorkspaceSync so localHydrationPromiseRef is populated
  // before the R2 startup sync effect awaits it.
  useEffect(() => {
    let cancelled = false;

    const loadLocalWorkspace = async () => {
      if (initialWorkspace) {
        return;
      }
      try {
        const loaded = await Promise.resolve(resolvedAdapter.loadWorkspace());
        if (
          cancelled ||
          hasUserMutatedRef.current ||
          !loaded ||
          loaded.profiles.length === 0
        ) {
          return;
        }
        const hasActive = loaded.profiles.some(
          (p) => p.id === loaded.activeProfileId,
        );
        const normalized: AppWorkspace = {
          schemaVersion: 1,
          activeProfileId: hasActive
            ? loaded.activeProfileId
            : loaded.profiles[0].id,
          profiles: loaded.profiles,
        };
        workspaceRef.current = normalized;
        setWorkspace(normalized);
        activeSemesterIdRef.current = 'all';
        setActiveSemesterIdState('all');
      } catch {
        // Keep starter workspace active if loading fails unexpectedly.
      }
    };

    const localPromise = loadLocalWorkspace().finally(() => {
      if (localHydrationPromiseRef.current === localPromise) {
        localHydrationPromiseRef.current = null;
      }
    });
    localHydrationPromiseRef.current = localPromise;

    return () => {
      cancelled = true;
    };
  }, [resolvedAdapter, initialWorkspace]);

  const hydrationKey = useMemo(
    () => ({ adapter: resolvedAdapter, initialWorkspace }),
    [resolvedAdapter, initialWorkspace],
  );

  const {
    r2Sync,
    markProfileDirty,
    scheduleDebouncedPush,
    triggerImmediatePush,
    handleProfileDeleted,
    handleWorkspaceImported,
  } = useR2WorkspaceSync({
    r2Client: resolvedR2Client,
    workspaceRef,
    activeSemesterIdRef,
    setActiveSemesterId,
    commitWorkspace,
    localHydrationPromiseRef,
    hydrationKey,
  });

  const mutateActiveProfile = useCallback(
    (mutator: (profile: Profile) => Profile | null) => {
      const prev = workspaceRef.current;
      const currentActive = getActiveProfile(prev);
      const updated = mutator(currentActive);
      if (!updated) {
        return;
      }

      const stamped: Profile = {
        ...updated,
        updatedAt: new Date().toISOString(),
      };
      commitWorkspace({
        schemaVersion: 1,
        activeProfileId: stamped.id,
        profiles: prev.profiles.map((p) =>
          p.id === currentActive.id ? stamped : p,
        ),
      });
      markProfileDirty(stamped.id);
      scheduleDebouncedPush(stamped.id);
    },
    [commitWorkspace, markProfileDirty, scheduleDebouncedPush],
  );

  const mutateSemester = useCallback(
    (
      semesterId: string,
      mutator: (semester: Semester, profile: Profile) => Semester | null,
    ) => {
      mutateActiveProfile((profile) => {
        const target = profile.semesters.find((s) => s.id === semesterId);
        if (!target) {
          return null;
        }
        const updatedSem = mutator(target, profile);
        if (!updatedSem) {
          return null;
        }
        return {
          ...profile,
          semesters: profile.semesters.map((s) =>
            s.id === semesterId ? updatedSem : s,
          ),
        };
      });
    },
    [mutateActiveProfile],
  );

  const mutateCourse = useCallback(
    (
      semesterId: string,
      courseId: string,
      mutator: (course: Course, profile: Profile) => Course | null,
    ) => {
      mutateSemester(semesterId, (semester, profile) => {
        const target = semester.courses.find((c) => c.id === courseId);
        if (!target) {
          return null;
        }
        const updatedCourse = mutator(target, profile);
        if (!updatedCourse) {
          return null;
        }
        return {
          ...semester,
          courses: semester.courses.map((c) =>
            c.id === courseId ? updatedCourse : c,
          ),
        };
      });
    },
    [mutateSemester],
  );

  const actions = useMemo<WorkspaceActions>(
    () => ({
      createProfile(name: string) {
        const prev = workspaceRef.current;
        const existingIds = new Set(prev.profiles.map((p) => p.id));
        const starter = createDefaultProfile(name);
        const profile: Profile = {
          ...starter,
          id: createUniqueId('profile', existingIds),
          updatedAt: new Date().toISOString(),
        };
        setActiveSemesterId('all');
        commitWorkspace({
          schemaVersion: 1,
          activeProfileId: profile.id,
          profiles: [...prev.profiles, profile],
        });
        markProfileDirty(profile.id);
        triggerImmediatePush(profile.id);
      },

      switchProfile(id: string) {
        const prev = workspaceRef.current;
        if (!prev.profiles.some((p) => p.id === id)) {
          return;
        }
        setActiveSemesterId('all');
        commitWorkspace({
          ...prev,
          activeProfileId: id,
        });
      },

      renameProfile(id: string, name: string) {
        const trimmed = name.trim();
        if (!trimmed) {
          return;
        }
        const prev = workspaceRef.current;
        if (!prev.profiles.some((p) => p.id === id)) {
          return;
        }
        const now = new Date().toISOString();
        commitWorkspace({
          ...prev,
          profiles: prev.profiles.map((p) =>
            p.id === id ? { ...p, name: trimmed, updatedAt: now } : p,
          ),
        });
        markProfileDirty(id);
        scheduleDebouncedPush(id);
      },

      duplicateProfile(id: string) {
        const prev = workspaceRef.current;
        const source = prev.profiles.find((p) => p.id === id);
        if (!source) {
          return;
        }
        const existingIds = new Set(prev.profiles.map((p) => p.id));
        const cloned = sanitizeProfile(source);
        const copy: Profile = {
          ...cloned,
          id: createUniqueId('profile', existingIds),
          name: `${source.name} (Bản sao)`,
          updatedAt: new Date().toISOString(),
        };
        setActiveSemesterId('all');
        commitWorkspace({
          schemaVersion: 1,
          activeProfileId: copy.id,
          profiles: [...prev.profiles, copy],
        });
        markProfileDirty(copy.id);
        triggerImmediatePush(copy.id);
      },

      deleteProfile(id: string): boolean {
        const prev = workspaceRef.current;
        if (prev.profiles.length <= 1) {
          return false;
        }
        const remaining = prev.profiles.filter((p) => p.id !== id);
        if (remaining.length === prev.profiles.length) {
          return false;
        }
        const nextActiveId =
          prev.activeProfileId === id ||
          !remaining.some((p) => p.id === prev.activeProfileId)
            ? remaining[0].id
            : prev.activeProfileId;

        setActiveSemesterId('all');
        commitWorkspace({
          schemaVersion: 1,
          activeProfileId: nextActiveId,
          profiles: remaining,
        });
        handleProfileDeleted(id);
        return true;
      },

      updateSettings(patch: Partial<ProfileSettings>) {
        mutateActiveProfile((profile) => ({
          ...profile,
          settings: {
            ...profile.settings,
            ...patch,
          },
        }));
      },

      updateGradingScale(tiers: GradeScaleTier[]) {
        const sorted = cloneGradingScale(tiers).sort(
          (a, b) => b.minScore10 - a.minScore10,
        );
        mutateActiveProfile((profile) => ({
          ...profile,
          gradingScale: sorted,
        }));
      },

      loadSampleData() {
        setActiveSemesterId('all');
        mutateActiveProfile((profile) => ({
          ...profile,
          semesters: createSampleSemesters(),
        }));
      },

      addSemester(name: string) {
        mutateActiveProfile((profile) => {
          const existingIds = new Set(profile.semesters.map((s) => s.id));
          const resolvedName =
            name.trim() || `Học kỳ ${profile.semesters.length + 1}`;
          const newSemester: Semester = {
            id: createUniqueId('sem', existingIds),
            name: resolvedName,
            order: profile.semesters.length,
            courses: [],
          };
          return {
            ...profile,
            semesters: [...profile.semesters, newSemester],
          };
        });
      },

      renameSemester(id: string, name: string) {
        const trimmed = name.trim();
        if (!trimmed) {
          return;
        }
        mutateSemester(id, (semester) => ({
          ...semester,
          name: trimmed,
        }));
      },

      moveSemester(id: string, direction: 'up' | 'down') {
        mutateActiveProfile((profile) => {
          const sorted = [...profile.semesters].sort(
            (a, b) => a.order - b.order,
          );
          const index = sorted.findIndex((s) => s.id === id);
          if (index === -1) {
            return null;
          }
          const targetIndex = direction === 'up' ? index - 1 : index + 1;
          if (targetIndex < 0 || targetIndex >= sorted.length) {
            return null;
          }
          const swapped = [...sorted];
          [swapped[index], swapped[targetIndex]] = [
            swapped[targetIndex],
            swapped[index],
          ];
          return {
            ...profile,
            semesters: swapped.map((sem, idx) => ({ ...sem, order: idx })),
          };
        });
      },

      deleteSemester(id: string) {
        mutateActiveProfile((profile) => {
          const targetSemester = profile.semesters.find((s) => s.id === id);
          if (!targetSemester) {
            return null;
          }
          const affectedGroupIds = new Set<string>();
          for (const course of targetSemester.courses) {
            const groupId = course.retakeGroupId?.trim();
            if (groupId) {
              affectedGroupIds.add(groupId);
            }
          }
          const remaining = profile.semesters
            .filter((s) => s.id !== id)
            .map((sem, idx) => ({ ...sem, order: idx }));
          if (activeSemesterIdRef.current === id) {
            setActiveSemesterId('all');
          }
          return {
            ...profile,
            semesters: clearOrphanRetakeGroups(remaining, affectedGroupIds),
          };
        });
      },

      addCourse(semesterId: string, initial?: Partial<Course>) {
        mutateSemester(semesterId, (semester, profile) => {
          const courseIds = collectProfileCourseIds(profile);
          const compIds = collectProfileComponentIds(profile);
          const sourceComponents = initial?.components
            ? initial.components
            : COMPONENT_TEMPLATES[0].components.map((c) => ({
                name: c.name,
                weightPercent: c.weightPercent,
                score: null as number | null,
              }));

          const defaultComponents: GradeComponent[] = sourceComponents.map(
            (comp) => {
              const cid = createUniqueId('comp', compIds);
              compIds.add(cid);
              const safeName =
                typeof comp.name === 'string' && comp.name.trim() !== ''
                  ? comp.name.trim()
                  : 'Thành phần mới';
              const safeWeight =
                typeof comp.weightPercent === 'number' &&
                Number.isFinite(comp.weightPercent) &&
                comp.weightPercent >= 0 &&
                comp.weightPercent <= 100
                  ? comp.weightPercent
                  : 0;
              const safeScore =
                comp.score !== null &&
                typeof comp.score === 'number' &&
                Number.isFinite(comp.score) &&
                comp.score >= 0 &&
                comp.score <= 10
                  ? comp.score
                  : null;
              return {
                id: cid,
                name: safeName,
                weightPercent: safeWeight,
                score: safeScore,
              };
            },
          );

          const course: Course = {
            id: createUniqueId('course', courseIds),
            name: initial?.name?.trim() || 'Môn học mới',
            credits:
              typeof initial?.credits === 'number' &&
              Number.isFinite(initial.credits) &&
              initial.credits > 0
                ? initial.credits
                : 3,
            status: initial?.status ?? 'in_progress',
            components: defaultComponents,
          };
          if (typeof initial?.code === 'string') {
            course.code = initial.code;
          }
          if (typeof initial?.retakeGroupId === 'string' && initial.retakeGroupId) {
            course.retakeGroupId = initial.retakeGroupId;
          }

          return {
            ...semester,
            courses: [...semester.courses, course],
          };
        });
      },

      updateCourse(
        semesterId: string,
        courseId: string,
        patch: Partial<Course>,
      ) {
        mutateCourse(semesterId, courseId, (course) => {
          const nextPatch: Partial<Course> = { ...patch };
          if ('name' in nextPatch) {
            if (typeof nextPatch.name !== 'string' || nextPatch.name.trim() === '') {
              delete nextPatch.name;
            } else {
              nextPatch.name = nextPatch.name.trim();
            }
          }
          if ('credits' in nextPatch) {
            if (
              typeof nextPatch.credits !== 'number' ||
              !Number.isFinite(nextPatch.credits) ||
              nextPatch.credits <= 0
            ) {
              delete nextPatch.credits;
            }
          }
          if (Object.keys(nextPatch).length === 0) {
            return null;
          }

          const next: Course = {
            ...course,
            ...nextPatch,
            id: course.id,
          };
          if (nextPatch.components) {
            next.components = nextPatch.components.map((c) => ({ ...c }));
          }
          if ('code' in nextPatch && nextPatch.code === undefined) {
            delete next.code;
          }
          if ('retakeGroupId' in nextPatch && !nextPatch.retakeGroupId) {
            delete next.retakeGroupId;
          }
          return next;
        });
      },

      deleteCourse(semesterId: string, courseId: string) {
        mutateActiveProfile((profile) => {
          const targetSemester = profile.semesters.find((s) => s.id === semesterId);
          if (!targetSemester) {
            return null;
          }
          const targetCourse = targetSemester.courses.find((c) => c.id === courseId);
          if (!targetCourse) {
            return null;
          }
          const affectedGroupIds = new Set<string>();
          const groupId = targetCourse.retakeGroupId?.trim();
          if (groupId) {
            affectedGroupIds.add(groupId);
          }

          const nextSemesters = profile.semesters.map((semester) =>
            semester.id === semesterId
              ? {
                  ...semester,
                  courses: semester.courses.filter((c) => c.id !== courseId),
                }
              : semester,
          );
          return {
            ...profile,
            semesters: clearOrphanRetakeGroups(nextSemesters, affectedGroupIds),
          };
        });
      },

      addComponent(semesterId: string, courseId: string) {
        mutateCourse(semesterId, courseId, (course, profile) => {
          const compIds = collectProfileComponentIds(profile);
          const newComp: GradeComponent = {
            id: createUniqueId('comp', compIds),
            name: 'Thành phần mới',
            weightPercent: 0,
            score: null,
          };
          return {
            ...course,
            components: [...course.components, newComp],
          };
        });
      },

      updateComponent(
        semesterId: string,
        courseId: string,
        compId: string,
        patch: Partial<GradeComponent>,
      ) {
        mutateCourse(semesterId, courseId, (course) => {
          if (!course.components.some((c) => c.id === compId)) {
            return null;
          }
          const nextPatch: Partial<GradeComponent> = { ...patch };
          if ('name' in nextPatch) {
            if (typeof nextPatch.name !== 'string' || nextPatch.name.trim() === '') {
              delete nextPatch.name;
            } else {
              nextPatch.name = nextPatch.name.trim();
            }
          }
          if ('weightPercent' in nextPatch) {
            if (
              typeof nextPatch.weightPercent !== 'number' ||
              !Number.isFinite(nextPatch.weightPercent) ||
              nextPatch.weightPercent < 0 ||
              nextPatch.weightPercent > 100
            ) {
              delete nextPatch.weightPercent;
            }
          }
          if ('score' in nextPatch) {
            if (
              nextPatch.score !== null &&
              (typeof nextPatch.score !== 'number' ||
                !Number.isFinite(nextPatch.score) ||
                nextPatch.score < 0 ||
                nextPatch.score > 10)
            ) {
              delete nextPatch.score;
            }
          }
          if (Object.keys(nextPatch).length === 0) {
            return null;
          }
          return {
            ...course,
            components: course.components.map((c) =>
              c.id === compId ? { ...c, ...nextPatch, id: c.id } : c,
            ),
          };
        });
      },

      deleteComponent(semesterId: string, courseId: string, compId: string) {
        mutateCourse(semesterId, courseId, (course) => {
          const remaining = course.components.filter((c) => c.id !== compId);
          if (remaining.length === course.components.length) {
            return null;
          }
          return {
            ...course,
            components: remaining,
          };
        });
      },

      applyComponentPreset(
        semesterId: string,
        courseId: string,
        weights: Array<{ name: string; weightPercent: number }>,
      ) {
        mutateCourse(semesterId, courseId, (course, profile) => {
          const compIds = collectProfileComponentIds(profile);
          const components: GradeComponent[] = weights.map((w) => {
            const cid = createUniqueId('comp', compIds);
            compIds.add(cid);
            return {
              id: cid,
              name: w.name,
              weightPercent: w.weightPercent,
              score: null,
            };
          });
          return {
            ...course,
            components,
          };
        });
      },

      importProfile(profile: Profile, mode: 'new' | 'overwrite') {
        const prev = workspaceRef.current;
        const sanitized = sanitizeProfile(profile);
        const now = new Date().toISOString();

        if (mode === 'new') {
          const forbiddenIds = new Set(prev.profiles.map((p) => p.id));
          forbiddenIds.add(sanitized.id);
          const freshId = createUniqueId('profile', forbiddenIds);
          const created: Profile = {
            ...sanitized,
            id: freshId,
            updatedAt: now,
          };
          setActiveSemesterId('all');
          commitWorkspace({
            schemaVersion: 1,
            activeProfileId: created.id,
            profiles: [...prev.profiles, created],
          });
          markProfileDirty(created.id);
          triggerImmediatePush(created.id);
          return;
        }

        const currentActive = getActiveProfile(prev);
        const hasMatch = prev.profiles.some((p) => p.id === sanitized.id);
        const targetId = hasMatch ? sanitized.id : currentActive.id;
        const replaced: Profile = {
          ...sanitized,
          id: targetId,
          updatedAt: now,
        };
        setActiveSemesterId('all');
        commitWorkspace({
          schemaVersion: 1,
          activeProfileId: targetId,
          profiles: prev.profiles.map((p) =>
            p.id === targetId ? replaced : p,
          ),
        });
        markProfileDirty(targetId);
        scheduleDebouncedPush(targetId);
      },

      importWorkspace(nextWorkspace: AppWorkspace) {
        const sanitized = sanitizeWorkspace(nextWorkspace);
        if (sanitized.profiles.length === 0) {
          return;
        }
        const hasActive = sanitized.profiles.some(
          (p) => p.id === sanitized.activeProfileId,
        );
        const normalized: AppWorkspace = {
          schemaVersion: 1,
          activeProfileId: hasActive
            ? sanitized.activeProfileId
            : sanitized.profiles[0].id,
          profiles: sanitized.profiles,
        };

        const prevProfiles = workspaceRef.current.profiles;
        setActiveSemesterId('all');
        commitWorkspace(normalized);
        handleWorkspaceImported(normalized.profiles, prevProfiles);
      },
    }),
    [
      commitWorkspace,
      handleProfileDeleted,
      handleWorkspaceImported,
      markProfileDirty,
      mutateActiveProfile,
      mutateCourse,
      mutateSemester,
      scheduleDebouncedPush,
      setActiveSemesterId,
      triggerImmediatePush,
    ],
  );

  const activeProfile = useMemo(() => getActiveProfile(workspace), [workspace]);

  const value = useMemo<WorkspaceStoreValue>(
    () => ({
      workspace,
      activeProfile,
      activeSemesterId,
      setActiveSemesterId,
      storageError,
      clearStorageError,
      actions,
      r2Sync,
    }),
    [
      workspace,
      activeProfile,
      activeSemesterId,
      setActiveSemesterId,
      storageError,
      clearStorageError,
      actions,
      r2Sync,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

/**
 * Accesses the current workspace state, active profile, semester filter, storage errors, and CRUD actions.
 */
export function useWorkspaceStore(): WorkspaceStoreValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error(
      'useWorkspaceStore must be used within a WorkspaceProvider',
    );
  }
  return ctx;
}
