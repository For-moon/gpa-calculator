import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import type { AppWorkspace, Profile } from '../engine/types';
import { exportProfileJson } from '../engine/validation';
import type { R2Client } from '../storage/r2Client';
import {
  allocateProfileR2Key,
  areKeyMapsEqual,
  collectRemoteProfileEntries,
  deduplicateRemoteProfiles,
  extractSyncErrorMessage,
  hasOwnKey,
  loadR2SyncMeta,
  mergeRemoteProfiles,
  rebindExclusiveProfileKey,
  saveR2SyncMeta,
  type R2SyncMeta,
} from '../storage/r2Sync';

const R2_AUTOSYNC_DEBOUNCE_MS = 500;

export type R2SyncStatus = 'idle' | 'pulling' | 'saving' | 'synced' | 'error';

export type R2SyncContextValue = {
  enabled: boolean;
  status: R2SyncStatus;
  error: string | null;
  keyByProfileId: Record<string, string>;
  syncNow: () => Promise<void>;
  clearError: () => void;
  notifyManualSave: (profileId: string, key: string) => void;
  notifyManualLoad: (
    key: string,
    loadedProfileId: string,
    mode: 'new' | 'overwrite',
  ) => void;
  notifyManualDelete: (key: string) => void;
};

export type UseR2WorkspaceSyncOptions = {
  r2Client: R2Client | null;
  workspaceRef: MutableRefObject<AppWorkspace>;
  activeSemesterIdRef: MutableRefObject<string>;
  setActiveSemesterId: (id: string) => void;
  commitWorkspace: (
    next: AppWorkspace,
    options?: { markUserMutated?: boolean },
  ) => void;
  localHydrationPromiseRef: MutableRefObject<Promise<void> | null>;
  hydrationKey: unknown;
};

export type R2WorkspaceSyncCoordinator = {
  r2Sync: R2SyncContextValue;
  markProfileDirty: (profileId: string) => void;
  scheduleDebouncedPush: (profileId: string) => void;
  triggerImmediatePush: (profileId: string) => void;
  handleProfileDeleted: (profileId: string) => void;
  handleWorkspaceImported: (
    importedProfiles: Profile[],
    prevProfiles: Profile[],
  ) => void;
};

function resolveActiveProfileId(workspace: AppWorkspace): string {
  return (
    workspace.profiles.find((p) => p.id === workspace.activeProfileId) ??
    workspace.profiles[0]
  ).id;
}

/**
 * Coordinates automatic multi-profile Cloudflare R2 synchronization:
 * startup flush + pull merge, per-profile debounced & immediate pushes,
 * cross-profile error isolation, tab-hide keepalive flush, and manual modal sync hooks.
 */
export function useR2WorkspaceSync({
  r2Client,
  workspaceRef,
  activeSemesterIdRef,
  setActiveSemesterId,
  commitWorkspace,
  localHydrationPromiseRef,
  hydrationKey,
}: UseR2WorkspaceSyncOptions): R2WorkspaceSyncCoordinator {
  const initialR2MetaRef = useRef<R2SyncMeta | null>(null);
  if (initialR2MetaRef.current === null) {
    initialR2MetaRef.current = loadR2SyncMeta();
  }
  const r2SyncMetaRef = useRef<R2SyncMeta>(initialR2MetaRef.current);
  const [keyByProfileId, setKeyByProfileId] = useState<Record<string, string>>(
    () => r2SyncMetaRef.current.keyByProfileId,
  );
  const [r2Status, setR2Status] = useState<R2SyncStatus>('idle');
  const [r2Error, setR2Error] = useState<string | null>(null);
  const r2ErrorRef = useRef<string | null>(null);

  const r2ClientRef = useRef<R2Client | null>(r2Client);
  r2ClientRef.current = r2Client;

  const editVersionRef = useRef<Map<string, number>>(new Map());
  const profileSaveSeqRef = useRef<Map<string, number>>(new Map());
  const profileDeleteSeqRef = useRef<Map<string, number>>(new Map());
  const inFlightSavePromisesRef = useRef<Map<string, Promise<string | null>>>(
    new Map(),
  );
  const inFlightDeletePromisesRef = useRef<Map<string, Promise<string | null>>>(
    new Map(),
  );
  const debounceTimersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());
  const knownRemoteKeysRef = useRef<Set<string>>(new Set());
  const pullSeqRef = useRef(0);
  const isPullingRef = useRef(false);
  const isMountedRef = useRef(true);

  const setSyncError = useCallback((nextError: string | null) => {
    r2ErrorRef.current = nextError;
    setR2Error(nextError);
  }, []);

  const clearR2Error = useCallback(() => {
    setSyncError(null);
    setR2Status((prev) => (prev === 'error' ? 'idle' : prev));
  }, [setSyncError]);

  const commitR2SyncMeta = useCallback((next: R2SyncMeta) => {
    const normalized: R2SyncMeta = {
      keyByProfileId: { ...next.keyByProfileId },
      dirtyProfileIds: [...next.dirtyProfileIds],
      pendingDeletes: next.pendingDeletes.map((item) => ({ ...item })),
    };
    const prevKeys = r2SyncMetaRef.current.keyByProfileId;
    r2SyncMetaRef.current = normalized;
    saveR2SyncMeta(normalized);
    if (!areKeyMapsEqual(prevKeys, normalized.keyByProfileId)) {
      setKeyByProfileId(normalized.keyByProfileId);
    }
  }, []);

  const updateR2SyncMeta = useCallback(
    (updater: (prev: R2SyncMeta) => R2SyncMeta) => {
      commitR2SyncMeta(updater(r2SyncMetaRef.current));
    },
    [commitR2SyncMeta],
  );

  const cancelDebounceTimer = useCallback((profileId: string) => {
    const existing = debounceTimersRef.current.get(profileId);
    if (existing !== undefined) {
      clearTimeout(existing);
      debounceTimersRef.current.delete(profileId);
    }
  }, []);

  const cancelAllDebounceTimers = useCallback(() => {
    for (const timer of debounceTimersRef.current.values()) {
      clearTimeout(timer);
    }
    debounceTimersRef.current.clear();
  }, []);

  const markSyncedIfIdle = useCallback(() => {
    if (
      !r2ClientRef.current ||
      isPullingRef.current ||
      inFlightSavePromisesRef.current.size > 0 ||
      inFlightDeletePromisesRef.current.size > 0 ||
      debounceTimersRef.current.size > 0
    ) {
      return;
    }

    const meta = r2SyncMetaRef.current;
    const hasPendingWork =
      meta.dirtyProfileIds.length > 0 || meta.pendingDeletes.length > 0;
    if (hasPendingWork) {
      if (r2ErrorRef.current !== null) {
        setR2Status('error');
      } else {
        setR2Status((prev) => (prev === 'saving' ? 'idle' : prev));
      }
      return;
    }

    setSyncError(null);
    setR2Status('synced');
  }, [setSyncError]);

  const bindManualProfileKey = useCallback(
    (profileId: string, key: string) => {
      cancelDebounceTimer(profileId);
      knownRemoteKeysRef.current.add(key);
      profileSaveSeqRef.current.set(
        profileId,
        (profileSaveSeqRef.current.get(profileId) ?? 0) + 1,
      );
      updateR2SyncMeta((curr) => ({
        keyByProfileId: rebindExclusiveProfileKey(
          curr.keyByProfileId,
          profileId,
          key,
        ),
        dirtyProfileIds: curr.dirtyProfileIds.filter((id) => id !== profileId),
        pendingDeletes: curr.pendingDeletes.filter(
          (d) => d.profileId !== profileId && d.key !== key,
        ),
      }));
      markSyncedIfIdle();
    },
    [cancelDebounceTimer, markSyncedIfIdle, updateR2SyncMeta],
  );

  const pushProfileToR2 = useCallback(
    (
      profileId: string,
      options?: { keepalive?: boolean },
    ): Promise<string | null> => {
      const client = r2ClientRef.current;
      if (!client || !isMountedRef.current) {
        return Promise.resolve(null);
      }

      const existingPromise = inFlightSavePromisesRef.current.get(profileId);
      if (existingPromise) {
        return existingPromise;
      }

      if (
        r2SyncMetaRef.current.pendingDeletes.some(
          (item) => item.profileId === profileId,
        )
      ) {
        return Promise.resolve(null);
      }

      const initialProfile = workspaceRef.current.profiles.find(
        (p) => p.id === profileId,
      );
      if (!initialProfile) {
        updateR2SyncMeta((prev) =>
          prev.dirtyProfileIds.includes(profileId)
            ? {
                ...prev,
                dirtyProfileIds: prev.dirtyProfileIds.filter(
                  (id) => id !== profileId,
                ),
              }
            : prev,
        );
        markSyncedIfIdle();
        return Promise.resolve(null);
      }

      cancelDebounceTimer(profileId);

      let savePromise: Promise<string | null> | null = null;
      const clearSelfIfCurrent = () => {
        if (
          savePromise &&
          inFlightSavePromisesRef.current.get(profileId) === savePromise
        ) {
          inFlightSavePromisesRef.current.delete(profileId);
        }
      };

      savePromise = (async (): Promise<string | null> => {
        try {
          while (true) {
            if (!isMountedRef.current || r2ClientRef.current !== client) {
              return null;
            }
            const profile = workspaceRef.current.profiles.find(
              (p) => p.id === profileId,
            );
            const isPendingDelete = r2SyncMetaRef.current.pendingDeletes.some(
              (d) => d.profileId === profileId,
            );
            if (!profile || isPendingDelete) {
              return null;
            }

            const capturedVersion = editVersionRef.current.get(profileId) ?? 0;
            const prevMeta = r2SyncMetaRef.current;
            const takenKeys = [
              ...Object.values(prevMeta.keyByProfileId),
              ...knownRemoteKeysRef.current,
            ];
            const key = allocateProfileR2Key(
              profile,
              prevMeta.keyByProfileId,
              takenKeys,
            );

            if (
              !hasOwnKey(prevMeta.keyByProfileId, profileId) ||
              prevMeta.keyByProfileId[profileId] !== key
            ) {
              updateR2SyncMeta((curr) => ({
                ...curr,
                keyByProfileId: {
                  ...curr.keyByProfileId,
                  [profileId]: key,
                },
              }));
            }
            knownRemoteKeysRef.current.add(key);

            if (!isPullingRef.current && r2ErrorRef.current === null) {
              setR2Status('saving');
            }

            try {
              await client.saveJsonToR2(
                key,
                exportProfileJson(profile),
                options,
              );
            } catch (err: unknown) {
              if (!isMountedRef.current || r2ClientRef.current !== client) {
                return null;
              }
              const stillExistsAfterErr = workspaceRef.current.profiles.some(
                (p) => p.id === profileId,
              );
              const pendingAfterErr = r2SyncMetaRef.current.pendingDeletes.some(
                (d) => d.profileId === profileId,
              );
              if (!stillExistsAfterErr) {
                clearSelfIfCurrent();
                if (!pendingAfterErr) {
                  markSyncedIfIdle();
                }
                return null;
              }
              const message = extractSyncErrorMessage(
                err,
                'Không thể đồng bộ hồ sơ lên Cloudflare R2.',
              );
              setSyncError(message);
              setR2Status('error');
              return message;
            }

            if (!isMountedRef.current || r2ClientRef.current !== client) {
              return null;
            }

            const stillExists = workspaceRef.current.profiles.some(
              (p) => p.id === profileId,
            );
            const pendingDeleteNow = r2SyncMetaRef.current.pendingDeletes.some(
              (d) => d.profileId === profileId,
            );
            if (!stillExists || pendingDeleteNow) {
              const inFlightDel = inFlightDeletePromisesRef.current.get(key);
              if (inFlightDel) {
                await inFlightDel;
              }
              if (!isMountedRef.current || r2ClientRef.current !== client) {
                return null;
              }
              try {
                await client.deleteObjectFromR2(key);
                if (!isMountedRef.current || r2ClientRef.current !== client) {
                  return null;
                }
                knownRemoteKeysRef.current.delete(key);
                updateR2SyncMeta((curr) => ({
                  ...curr,
                  pendingDeletes: curr.pendingDeletes.filter(
                    (d) => !(d.profileId === profileId && d.key === key),
                  ),
                }));
                clearSelfIfCurrent();
                markSyncedIfIdle();
                return null;
              } catch (delErr: unknown) {
                if (!isMountedRef.current || r2ClientRef.current !== client) {
                  return null;
                }
                updateR2SyncMeta((curr) => {
                  const hasEntry = curr.pendingDeletes.some(
                    (d) => d.profileId === profileId && d.key === key,
                  );
                  return hasEntry
                    ? curr
                    : {
                        ...curr,
                        pendingDeletes: [
                          ...curr.pendingDeletes,
                          { profileId, key },
                        ],
                      };
                });
                clearSelfIfCurrent();
                const message = extractSyncErrorMessage(
                  delErr,
                  'Không thể xóa hồ sơ trên Cloudflare R2.',
                );
                setSyncError(message);
                setR2Status('error');
                return message;
              }
            }

            const latestVersion = editVersionRef.current.get(profileId) ?? 0;
            if (latestVersion !== capturedVersion) {
              cancelDebounceTimer(profileId);
              continue;
            }

            profileSaveSeqRef.current.set(
              profileId,
              (profileSaveSeqRef.current.get(profileId) ?? 0) + 1,
            );
            updateR2SyncMeta((curr) => ({
              ...curr,
              dirtyProfileIds: curr.dirtyProfileIds.filter(
                (id) => id !== profileId,
              ),
            }));

            clearSelfIfCurrent();
            markSyncedIfIdle();
            return null;
          }
        } finally {
          clearSelfIfCurrent();
        }
      })();

      inFlightSavePromisesRef.current.set(profileId, savePromise);
      return savePromise;
    },
    [
      cancelDebounceTimer,
      markSyncedIfIdle,
      setSyncError,
      updateR2SyncMeta,
      workspaceRef,
    ],
  );

  const deleteRemoteProfileObject = useCallback(
    (profileId: string, key: string): Promise<string | null> => {
      const client = r2ClientRef.current;
      if (!client || !isMountedRef.current) {
        return Promise.resolve(null);
      }

      const existingDelete = inFlightDeletePromisesRef.current.get(key);
      if (existingDelete) {
        return existingDelete;
      }

      if (!isPullingRef.current && r2ErrorRef.current === null) {
        setR2Status('saving');
      }

      let deletePromise: Promise<string | null> | null = null;
      const clearSelfIfCurrent = () => {
        if (
          deletePromise &&
          inFlightDeletePromisesRef.current.get(key) === deletePromise
        ) {
          inFlightDeletePromisesRef.current.delete(key);
        }
      };

      deletePromise = (async (): Promise<string | null> => {
        try {
          await client.deleteObjectFromR2(key);
          if (!isMountedRef.current || r2ClientRef.current !== client) {
            return null;
          }
          knownRemoteKeysRef.current.delete(key);
          updateR2SyncMeta((curr) => ({
            ...curr,
            pendingDeletes: curr.pendingDeletes.filter(
              (item) => !(item.profileId === profileId && item.key === key),
            ),
          }));
          clearSelfIfCurrent();
          markSyncedIfIdle();
          return null;
        } catch (err: unknown) {
          if (!isMountedRef.current || r2ClientRef.current !== client) {
            return null;
          }
          clearSelfIfCurrent();
          const message = extractSyncErrorMessage(
            err,
            'Không thể xóa hồ sơ trên Cloudflare R2.',
          );
          setSyncError(message);
          setR2Status('error');
          return message;
        } finally {
          clearSelfIfCurrent();
        }
      })();

      inFlightDeletePromisesRef.current.set(key, deletePromise);
      return deletePromise;
    },
    [markSyncedIfIdle, setSyncError, updateR2SyncMeta],
  );

  const flushPendingSync = useCallback(
    async (client: R2Client): Promise<string[]> => {
      const errors: string[] = [];
      const attemptedDeleteKeys = new Set<string>();
      const attemptedSaveIds = new Set<string>();

      while (isMountedRef.current && r2ClientRef.current === client) {
        const metaSnapshot = r2SyncMetaRef.current;
        const deletesToRun = metaSnapshot.pendingDeletes.filter(
          (item) => !attemptedDeleteKeys.has(item.key),
        );
        const pendingDeleteIds = new Set(
          metaSnapshot.pendingDeletes.map((d) => d.profileId),
        );
        const inFlightDeletesToAwait = Array.from(
          inFlightDeletePromisesRef.current.entries(),
        )
          .filter(([key]) => !attemptedDeleteKeys.has(key))
          .map(([key, promise]) => ({ key, promise }));
        const savesToRun = Array.from(
          new Set<string>([
            ...metaSnapshot.dirtyProfileIds.filter(
              (id) => !pendingDeleteIds.has(id),
            ),
            ...inFlightSavePromisesRef.current.keys(),
          ]),
        ).filter((id) => !attemptedSaveIds.has(id));

        if (
          deletesToRun.length === 0 &&
          inFlightDeletesToAwait.length === 0 &&
          savesToRun.length === 0
        ) {
          break;
        }

        if (deletesToRun.length > 0 || inFlightDeletesToAwait.length > 0) {
          for (const item of deletesToRun) {
            attemptedDeleteKeys.add(item.key);
          }
          for (const item of inFlightDeletesToAwait) {
            attemptedDeleteKeys.add(item.key);
          }
          const deleteResults = await Promise.allSettled([
            ...deletesToRun.map((item) =>
              deleteRemoteProfileObject(item.profileId, item.key),
            ),
            ...inFlightDeletesToAwait.map((item) => item.promise),
          ]);
          for (const res of deleteResults) {
            if (res.status === 'fulfilled' && res.value) {
              errors.push(res.value);
            }
          }
          continue;
        }

        for (const id of savesToRun) {
          attemptedSaveIds.add(id);
        }
        const pushResults = await Promise.allSettled(
          savesToRun.map((id) => pushProfileToR2(id)),
        );
        for (const res of pushResults) {
          if (res.status === 'fulfilled' && res.value) {
            errors.push(res.value);
          }
        }
      }

      return errors;
    },
    [deleteRemoteProfileObject, pushProfileToR2],
  );

  const syncPullFromR2 = useCallback(
    async (
      client: R2Client,
      preExistingErrors: string[] = [],
    ): Promise<void> => {
      const seq = ++pullSeqRef.current;
      isPullingRef.current = true;
      setR2Status('pulling');
      if (preExistingErrors.length === 0 && r2ErrorRef.current === null) {
        setSyncError(null);
      }

      const pullStartEditVersions = new Map(editVersionRef.current);
      const pullStartSaveSeqs = new Map(profileSaveSeqRef.current);
      const pullStartDeleteSeqs = new Map(profileDeleteSeqRef.current);

      let objects: Awaited<ReturnType<R2Client['listObjects']>>;
      try {
        objects = await client.listObjects();
      } catch (err: unknown) {
        if (
          !isMountedRef.current ||
          r2ClientRef.current !== client ||
          seq !== pullSeqRef.current
        ) {
          return;
        }
        isPullingRef.current = false;
        setSyncError(
          extractSyncErrorMessage(
            err,
            'Không thể tải danh sách hồ sơ từ Cloudflare R2.',
          ),
        );
        setR2Status('error');
        return;
      }

      if (
        !isMountedRef.current ||
        r2ClientRef.current !== client ||
        seq !== pullSeqRef.current
      ) {
        return;
      }

      const nextKnownKeys = new Set(objects.map((o) => o.key));
      for (const id of inFlightSavePromisesRef.current.keys()) {
        const mapped = r2SyncMetaRef.current.keyByProfileId[id];
        if (mapped) {
          nextKnownKeys.add(mapped);
        }
      }
      knownRemoteKeysRef.current = nextKnownKeys;

      const candidates = objects.filter(
        (item) => item.kind === 'profile' || item.kind === null,
      );
      const settled = await Promise.allSettled(
        candidates.map((candidate) => client.loadJsonFromR2(candidate.key)),
      );

      if (
        !isMountedRef.current ||
        r2ClientRef.current !== client ||
        seq !== pullSeqRef.current
      ) {
        return;
      }

      const currentWorkspace = workspaceRef.current;
      const currentMeta = r2SyncMetaRef.current;
      const { remoteEntries, warnings: loadWarnings } =
        collectRemoteProfileEntries(
          candidates,
          settled,
          currentWorkspace,
          currentMeta,
          preExistingErrors,
        );

      const deletedMidPullIds = new Set<string>();
      for (const [id, delSeq] of profileDeleteSeqRef.current.entries()) {
        if (
          delSeq !== (pullStartDeleteSeqs.get(id) ?? 0) &&
          !currentWorkspace.profiles.some((p) => p.id === id)
        ) {
          deletedMidPullIds.add(id);
        }
      }

      const protectedMidPullIds = new Set<string>();
      for (const local of currentWorkspace.profiles) {
        const editChanged =
          (editVersionRef.current.get(local.id) ?? 0) !==
          (pullStartEditVersions.get(local.id) ?? 0);
        const saveChanged =
          (profileSaveSeqRef.current.get(local.id) ?? 0) !==
          (pullStartSaveSeqs.get(local.id) ?? 0);
        const saveInFlight = inFlightSavePromisesRef.current.has(local.id);
        if (editChanged || saveChanged || saveInFlight) {
          protectedMidPullIds.add(local.id);
        }
      }

      const dedupedRemote = deduplicateRemoteProfiles(remoteEntries).filter(
        (entry) => !deletedMidPullIds.has(entry.profile.id),
      );
      const mergeSyncMeta: R2SyncMeta = {
        ...currentMeta,
        dirtyProfileIds: Array.from(
          new Set([...currentMeta.dirtyProfileIds, ...protectedMidPullIds]),
        ),
      };
      const merged = mergeRemoteProfiles({
        localProfiles: currentWorkspace.profiles,
        activeProfileId: currentWorkspace.activeProfileId,
        remoteEntries: dedupedRemote,
        syncMeta: mergeSyncMeta,
      });

      const realDirtySet = new Set(currentMeta.dirtyProfileIds);
      const newlyQueuedSet = new Set(merged.newlyQueuedLocalIds);
      const finalNextSyncMeta: R2SyncMeta = {
        ...merged.nextSyncMeta,
        dirtyProfileIds: merged.nextSyncMeta.dirtyProfileIds.filter(
          (id) =>
            !protectedMidPullIds.has(id) ||
            realDirtySet.has(id) ||
            newlyQueuedSet.has(id),
        ),
      };

      const nextWorkspace: AppWorkspace = {
        schemaVersion: 1,
        activeProfileId: merged.nextActiveProfileId,
        profiles: merged.mergedProfiles,
      };

      const nextActiveProfile = merged.mergedProfiles.find(
        (p) => p.id === merged.nextActiveProfileId,
      );
      const currentSem = activeSemesterIdRef.current;
      const semStillExists =
        currentSem === 'all' ||
        (nextActiveProfile?.semesters.some((s) => s.id === currentSem) ?? false);
      if (
        merged.nextActiveProfileId !== currentWorkspace.activeProfileId ||
        !semStillExists
      ) {
        setActiveSemesterId('all');
      }

      commitWorkspace(nextWorkspace, { markUserMutated: false });
      commitR2SyncMeta(finalNextSyncMeta);

      isPullingRef.current = false;

      if (merged.newlyQueuedLocalIds.length > 0) {
        const flushNewResults = await Promise.allSettled(
          merged.newlyQueuedLocalIds.map((id) => pushProfileToR2(id)),
        );
        for (const res of flushNewResults) {
          if (res.status === 'fulfilled' && res.value) {
            loadWarnings.push(res.value);
          }
        }
      }

      if (
        !isMountedRef.current ||
        r2ClientRef.current !== client ||
        seq !== pullSeqRef.current
      ) {
        return;
      }

      if (loadWarnings.length > 0) {
        setSyncError(loadWarnings.join(' | '));
        setR2Status('error');
        return;
      }

      const latestMeta = r2SyncMetaRef.current;
      const hasPendingWork =
        latestMeta.dirtyProfileIds.length > 0 ||
        latestMeta.pendingDeletes.length > 0;
      const isIdle =
        inFlightSavePromisesRef.current.size === 0 &&
        inFlightDeletePromisesRef.current.size === 0 &&
        debounceTimersRef.current.size === 0;

      if (!hasPendingWork && isIdle) {
        setSyncError(null);
        setR2Status('synced');
      } else if (r2ErrorRef.current !== null) {
        setR2Status('error');
      } else if (!isIdle) {
        setR2Status('saving');
      } else {
        setR2Status('idle');
      }
    },
    [
      activeSemesterIdRef,
      commitR2SyncMeta,
      commitWorkspace,
      pushProfileToR2,
      setActiveSemesterId,
      setSyncError,
      workspaceRef,
    ],
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cancelAllDebounceTimers();
    };
  }, [cancelAllDebounceTimers]);

  useEffect(() => {
    let cancelled = false;
    const targetR2Client = r2Client;
    void hydrationKey;

    if (!targetR2Client) {
      cancelAllDebounceTimers();
      inFlightSavePromisesRef.current.clear();
      inFlightDeletePromisesRef.current.clear();
      knownRemoteKeysRef.current.clear();
      isPullingRef.current = false;
      pullSeqRef.current += 1;
      setSyncError(null);
      setR2Status('idle');
      return () => {
        cancelled = true;
        cancelAllDebounceTimers();
      };
    }

    const startSyncAfterHydration = async () => {
      if (localHydrationPromiseRef.current) {
        await localHydrationPromiseRef.current;
      }
      if (cancelled || r2ClientRef.current !== targetR2Client) {
        return;
      }
      const flushErrors = await flushPendingSync(targetR2Client);
      if (cancelled || r2ClientRef.current !== targetR2Client) {
        return;
      }
      await syncPullFromR2(targetR2Client, flushErrors);
    };

    void startSyncAfterHydration();

    return () => {
      cancelled = true;
      cancelAllDebounceTimers();
    };
  }, [
    r2Client,
    hydrationKey,
    localHydrationPromiseRef,
    cancelAllDebounceTimers,
    flushPendingSync,
    syncPullFromR2,
    setSyncError,
  ]);

  useEffect(() => {
    if (!r2Client) {
      return;
    }

    const flushPendingDebouncedSaves = () => {
      const pendingIds = Array.from(debounceTimersRef.current.keys());
      for (const profileId of pendingIds) {
        cancelDebounceTimer(profileId);
        void pushProfileToR2(profileId, { keepalive: true });
      }
    };

    const handleVisibilityChange = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        flushPendingDebouncedSaves();
      }
    };

    const handlePageHide = () => {
      flushPendingDebouncedSaves();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide);
      }
    };
  }, [r2Client, cancelDebounceTimer, pushProfileToR2]);

  const markProfileDirty = useCallback(
    (profileId: string) => {
      editVersionRef.current.set(
        profileId,
        (editVersionRef.current.get(profileId) ?? 0) + 1,
      );
      updateR2SyncMeta((curr) =>
        curr.dirtyProfileIds.includes(profileId)
          ? curr
          : {
              ...curr,
              dirtyProfileIds: [...curr.dirtyProfileIds, profileId],
            },
      );
    },
    [updateR2SyncMeta],
  );

  const scheduleDebouncedPush = useCallback(
    (profileId: string) => {
      if (!r2ClientRef.current) {
        return;
      }
      cancelDebounceTimer(profileId);
      if (!isPullingRef.current && r2ErrorRef.current === null) {
        setR2Status('saving');
      }
      const timer = setTimeout(() => {
        debounceTimersRef.current.delete(profileId);
        void pushProfileToR2(profileId);
      }, R2_AUTOSYNC_DEBOUNCE_MS);
      debounceTimersRef.current.set(profileId, timer);
    },
    [cancelDebounceTimer, pushProfileToR2],
  );

  const triggerImmediatePush = useCallback(
    (profileId: string) => {
      if (!r2ClientRef.current) {
        return;
      }
      cancelDebounceTimer(profileId);
      void pushProfileToR2(profileId);
    },
    [cancelDebounceTimer, pushProfileToR2],
  );

  const syncNow = useCallback(async (): Promise<void> => {
    const client = r2ClientRef.current;
    if (!client) {
      return;
    }
    if (localHydrationPromiseRef.current) {
      await localHydrationPromiseRef.current;
    }
    if (!isMountedRef.current || r2ClientRef.current !== client) {
      return;
    }
    const flushErrors = await flushPendingSync(client);
    if (!isMountedRef.current || r2ClientRef.current !== client) {
      return;
    }
    await syncPullFromR2(client, flushErrors);
  }, [flushPendingSync, localHydrationPromiseRef, syncPullFromR2]);

  const notifyManualSave = useCallback(
    (profileId: string, key: string) => {
      bindManualProfileKey(profileId, key);
    },
    [bindManualProfileKey],
  );

  const notifyManualLoad = useCallback(
    (key: string, loadedProfileId: string, mode: 'new' | 'overwrite') => {
      knownRemoteKeysRef.current.add(key);
      if (mode !== 'overwrite') {
        return;
      }
      const currentWorkspace = workspaceRef.current;
      const targetId = currentWorkspace.profiles.some(
        (p) => p.id === loadedProfileId,
      )
        ? loadedProfileId
        : resolveActiveProfileId(currentWorkspace);
      bindManualProfileKey(targetId, key);
    },
    [bindManualProfileKey, workspaceRef],
  );

  const notifyManualDelete = useCallback(
    (key: string) => {
      knownRemoteKeysRef.current.delete(key);
      const prevMeta = r2SyncMetaRef.current;
      const matchedIds = Object.entries(prevMeta.keyByProfileId)
        .filter(([, mappedKey]) => mappedKey === key)
        .map(([id]) => id);

      for (const id of matchedIds) {
        cancelDebounceTimer(id);
        profileDeleteSeqRef.current.set(
          id,
          (profileDeleteSeqRef.current.get(id) ?? 0) + 1,
        );
      }

      const matchedSet = new Set(matchedIds);
      const nextKeys: Record<string, string> = {};
      for (const [id, mappedKey] of Object.entries(prevMeta.keyByProfileId)) {
        if (mappedKey !== key) {
          nextKeys[id] = mappedKey;
        }
      }

      commitR2SyncMeta({
        keyByProfileId: nextKeys,
        dirtyProfileIds: prevMeta.dirtyProfileIds.filter(
          (id) => !matchedSet.has(id),
        ),
        pendingDeletes: prevMeta.pendingDeletes.filter((d) => d.key !== key),
      });

      if (matchedSet.size === 0) {
        markSyncedIfIdle();
        return;
      }

      const prevWorkspace = workspaceRef.current;
      if (prevWorkspace.profiles.length <= 1) {
        markSyncedIfIdle();
        return;
      }

      const remaining = prevWorkspace.profiles.filter(
        (p) => !matchedSet.has(p.id),
      );
      if (
        remaining.length === 0 ||
        remaining.length === prevWorkspace.profiles.length
      ) {
        markSyncedIfIdle();
        return;
      }

      const activeRemoved = !remaining.some(
        (p) => p.id === prevWorkspace.activeProfileId,
      );
      const nextActiveProfileId = activeRemoved
        ? remaining[0].id
        : prevWorkspace.activeProfileId;

      if (activeRemoved) {
        setActiveSemesterId('all');
      }

      commitWorkspace({
        schemaVersion: 1,
        activeProfileId: nextActiveProfileId,
        profiles: remaining,
      });
      markSyncedIfIdle();
    },
    [
      cancelDebounceTimer,
      commitR2SyncMeta,
      commitWorkspace,
      markSyncedIfIdle,
      setActiveSemesterId,
      workspaceRef,
    ],
  );

  const handleProfileDeleted = useCallback(
    (profileId: string) => {
      cancelDebounceTimer(profileId);
      profileDeleteSeqRef.current.set(
        profileId,
        (profileDeleteSeqRef.current.get(profileId) ?? 0) + 1,
      );
      const prevMeta = r2SyncMetaRef.current;
      const existingKey = hasOwnKey(prevMeta.keyByProfileId, profileId)
        ? prevMeta.keyByProfileId[profileId]
        : undefined;

      if (r2ClientRef.current && existingKey) {
        const nextKeys = { ...prevMeta.keyByProfileId };
        delete nextKeys[profileId];
        const hasPending = prevMeta.pendingDeletes.some(
          (d) => d.profileId === profileId && d.key === existingKey,
        );
        commitR2SyncMeta({
          keyByProfileId: nextKeys,
          dirtyProfileIds: prevMeta.dirtyProfileIds.filter(
            (pid) => pid !== profileId,
          ),
          pendingDeletes: hasPending
            ? prevMeta.pendingDeletes
            : [
                ...prevMeta.pendingDeletes,
                { profileId, key: existingKey },
              ],
        });
        void deleteRemoteProfileObject(profileId, existingKey);
      } else if (prevMeta.dirtyProfileIds.includes(profileId)) {
        commitR2SyncMeta({
          ...prevMeta,
          dirtyProfileIds: prevMeta.dirtyProfileIds.filter(
            (pid) => pid !== profileId,
          ),
        });
        markSyncedIfIdle();
      } else {
        markSyncedIfIdle();
      }
    },
    [
      cancelDebounceTimer,
      commitR2SyncMeta,
      deleteRemoteProfileObject,
      markSyncedIfIdle,
    ],
  );

  const handleWorkspaceImported = useCallback(
    (importedProfiles: Profile[], prevProfiles: Profile[]) => {
      cancelAllDebounceTimers();
      const importedIds = new Set(importedProfiles.map((p) => p.id));
      for (const oldProfile of prevProfiles) {
        if (!importedIds.has(oldProfile.id)) {
          profileDeleteSeqRef.current.set(
            oldProfile.id,
            (profileDeleteSeqRef.current.get(oldProfile.id) ?? 0) + 1,
          );
        }
      }

      const prevMeta = r2SyncMetaRef.current;
      const nextKeys: Record<string, string> = {};
      for (const p of importedProfiles) {
        if (hasOwnKey(prevMeta.keyByProfileId, p.id)) {
          nextKeys[p.id] = prevMeta.keyByProfileId[p.id];
        }
      }

      const dirtyImportedIds: string[] = [];
      for (const p of importedProfiles) {
        editVersionRef.current.set(
          p.id,
          (editVersionRef.current.get(p.id) ?? 0) + 1,
        );
        if (p.semesters.length > 0) {
          dirtyImportedIds.push(p.id);
        }
      }

      const nextPendingDeletes = prevMeta.pendingDeletes.filter(
        (d) => !importedIds.has(d.profileId),
      );

      commitR2SyncMeta({
        keyByProfileId: nextKeys,
        dirtyProfileIds: dirtyImportedIds,
        pendingDeletes: nextPendingDeletes,
      });

      if (r2ClientRef.current) {
        if (dirtyImportedIds.length > 0) {
          for (const id of dirtyImportedIds) {
            void pushProfileToR2(id);
          }
        } else {
          markSyncedIfIdle();
        }
      }
    },
    [
      cancelAllDebounceTimers,
      commitR2SyncMeta,
      markSyncedIfIdle,
      pushProfileToR2,
    ],
  );

  const r2Sync = useMemo<R2SyncContextValue>(
    () => ({
      enabled: r2Client !== null,
      status: r2Status,
      error: r2Error,
      keyByProfileId,
      syncNow,
      clearError: clearR2Error,
      notifyManualSave,
      notifyManualLoad,
      notifyManualDelete,
    }),
    [
      r2Client,
      r2Status,
      r2Error,
      keyByProfileId,
      syncNow,
      clearR2Error,
      notifyManualSave,
      notifyManualLoad,
      notifyManualDelete,
    ],
  );

  return {
    r2Sync,
    markProfileDirty,
    scheduleDebouncedPush,
    triggerImmediatePush,
    handleProfileDeleted,
    handleWorkspaceImported,
  };
}
