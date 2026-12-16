import { slugifyProfileName } from '../components/slugify';
import { createDefaultProfile } from '../engine/presets';
import type { AppWorkspace, Profile } from '../engine/types';
import type { R2LoadedPayload } from './r2Client';

export const R2_SYNC_META_STORAGE_KEY = 'gpa_calc_r2_sync_v1';

export const R2_SAFE_KEY_REGEX =
  /^(?!.*\/\/)(?!.*\.\.)[a-zA-Z0-9][a-zA-Z0-9._/-]{0,194}\.json$/;

const MAX_PROFILE_SLUG_LENGTH = 200 - 'profiles/'.length - '.json'.length;
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type R2PendingDelete = {
  profileId: string;
  key: string;
};

export type R2SyncMeta = {
  keyByProfileId: Record<string, string>;
  dirtyProfileIds: string[];
  pendingDeletes: R2PendingDelete[];
};

export type RemoteProfileEntry = {
  key: string;
  profile: Profile;
};

export type MergeRemoteProfilesInput = {
  localProfiles: Profile[];
  activeProfileId: string;
  remoteEntries: RemoteProfileEntry[];
  syncMeta: R2SyncMeta;
};

export type MergeRemoteProfilesResult = {
  mergedProfiles: Profile[];
  nextActiveProfileId: string;
  nextSyncMeta: R2SyncMeta;
  newlyQueuedLocalIds: string[];
};

export function hasOwnKey(record: Record<string, string>, key: string): boolean {
  return !UNSAFE_OBJECT_KEYS.has(key) && Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Returns true if two profile-to-R2-key maps contain the exact same entries.
 */
export function areKeyMapsEqual(
  a: Record<string, string>,
  b: Record<string, string>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

/**
 * Exclusively binds `profileId` to `key`, removing any stale mappings pointing to `key` or `profileId`.
 */
export function rebindExclusiveProfileKey(
  keyByProfileId: Record<string, string>,
  profileId: string,
  key: string,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [id, mappedKey] of Object.entries(keyByProfileId)) {
    if (id !== profileId && mappedKey !== key) {
      next[id] = mappedKey;
    }
  }
  if (!UNSAFE_OBJECT_KEYS.has(profileId)) {
    next[profileId] = key;
  }
  return next;
}

/**
 * Extracts a non-empty error message from an unknown thrown value, falling back to `fallback`.
 */
export function extractSyncErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

/**
 * Collects settled remote profile loads and preserves clean local profiles whose remote fetch failed
 * (preventing false deletion cleanup when the remote object is still listed on R2).
 */
export function collectRemoteProfileEntries(
  candidates: ReadonlyArray<{ key: string }>,
  settled: PromiseSettledResult<R2LoadedPayload>[],
  currentWorkspace: AppWorkspace,
  currentMeta: R2SyncMeta,
  preExistingErrors: string[],
): { remoteEntries: RemoteProfileEntry[]; warnings: string[] } {
  const remoteEntries: RemoteProfileEntry[] = [];
  const warnings: string[] = [...preExistingErrors];
  const failedKeys = new Set<string>();

  settled.forEach((outcome, index) => {
    const candidate = candidates[index];
    if (outcome.status === 'fulfilled') {
      if (outcome.value.result.kind === 'profile') {
        remoteEntries.push({
          key: outcome.value.key,
          profile: outcome.value.result.profile,
        });
      }
      return;
    }
    failedKeys.add(candidate.key);
    warnings.push(
      `${candidate.key}: ${extractSyncErrorMessage(
        outcome.reason,
        'Không thể tải tệp từ Cloudflare R2.',
      )}`,
    );
  });

  // Preserve clean local profiles whose remote file is still listed on R2
  // when its individual fetch failed, preventing false deletion cleanup.
  for (const local of currentWorkspace.profiles) {
    const mappedKey = hasOwnKey(currentMeta.keyByProfileId, local.id)
      ? currentMeta.keyByProfileId[local.id]
      : undefined;
    if (
      mappedKey &&
      failedKeys.has(mappedKey) &&
      !remoteEntries.some((entry) => entry.profile.id === local.id)
    ) {
      remoteEntries.push({ key: mappedKey, profile: local });
    }
  }

  return { remoteEntries, warnings };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createEmptyR2SyncMeta(): R2SyncMeta {
  return {
    keyByProfileId: {},
    dirtyProfileIds: [],
    pendingDeletes: [],
  };
}

function sanitizeR2SyncMeta(raw: unknown): R2SyncMeta {
  if (!isPlainRecord(raw)) {
    return createEmptyR2SyncMeta();
  }

  const keyByProfileId: Record<string, string> = {};
  if (isPlainRecord(raw.keyByProfileId)) {
    for (const [profileId, key] of Object.entries(raw.keyByProfileId)) {
      if (
        profileId.length > 0 &&
        !UNSAFE_OBJECT_KEYS.has(profileId) &&
        typeof key === 'string' &&
        R2_SAFE_KEY_REGEX.test(key)
      ) {
        keyByProfileId[profileId] = key;
      }
    }
  }

  const dirtySet = new Set<string>();
  if (Array.isArray(raw.dirtyProfileIds)) {
    for (const item of raw.dirtyProfileIds) {
      if (typeof item === 'string' && item.length > 0) {
        dirtySet.add(item);
      }
    }
  }

  const pendingDeletes: R2PendingDelete[] = [];
  const seenPendingKeys = new Set<string>();
  if (Array.isArray(raw.pendingDeletes)) {
    for (const item of raw.pendingDeletes) {
      if (!isPlainRecord(item)) {
        continue;
      }
      const { profileId, key } = item;
      if (
        typeof profileId === 'string' &&
        profileId.length > 0 &&
        typeof key === 'string' &&
        R2_SAFE_KEY_REGEX.test(key)
      ) {
        const dedupeKey = `${profileId}\0${key}`;
        if (!seenPendingKeys.has(dedupeKey)) {
          seenPendingKeys.add(dedupeKey);
          pendingDeletes.push({ profileId, key });
        }
      }
    }
  }

  return {
    keyByProfileId,
    dirtyProfileIds: Array.from(dirtySet),
    pendingDeletes,
  };
}

function resolveStorage(storage?: Storage): Storage | undefined {
  if (storage) {
    return storage;
  }
  return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined;
}

/**
 * Loads persisted R2 sync metadata from storage, returning a clean empty structure on missing or invalid data.
 */
export function loadR2SyncMeta(storage?: Storage): R2SyncMeta {
  try {
    const target = resolveStorage(storage);
    if (!target) {
      return createEmptyR2SyncMeta();
    }
    const rawText = target.getItem(R2_SYNC_META_STORAGE_KEY);
    if (!rawText) {
      return createEmptyR2SyncMeta();
    }
    return sanitizeR2SyncMeta(JSON.parse(rawText));
  } catch {
    return createEmptyR2SyncMeta();
  }
}

/**
 * Persists sanitized R2 sync metadata to storage, swallowing storage errors cleanly.
 */
export function saveR2SyncMeta(meta: R2SyncMeta, storage?: Storage): void {
  try {
    const target = resolveStorage(storage);
    if (!target) {
      return;
    }
    target.setItem(R2_SYNC_META_STORAGE_KEY, JSON.stringify(sanitizeR2SyncMeta(meta)));
  } catch {
    // Ignore storage quota or security errors so sync state remains non-fatal.
  }
}

function truncateSlug(slug: string, maxLength: number): string {
  const sliced = slug.slice(0, maxLength).replace(/-+$/g, '');
  if (sliced.length > 0) {
    return sliced;
  }
  return 'ho-so'.slice(0, maxLength);
}

/**
 * Allocates a collision-free, R2-safe object key under `profiles/` for a profile,
 * reusing an existing valid mapping for `profile.id` when available.
 */
export function allocateProfileR2Key(
  profile: Profile,
  keyByProfileId: Record<string, string>,
  takenKeys: Iterable<string>,
): string {
  if (hasOwnKey(keyByProfileId, profile.id)) {
    const existingKey = keyByProfileId[profile.id];
    if (R2_SAFE_KEY_REGEX.test(existingKey)) {
      return existingKey;
    }
  }

  const claimedKeys = new Set<string>(takenKeys);
  for (const [otherId, mappedKey] of Object.entries(keyByProfileId)) {
    if (otherId !== profile.id && R2_SAFE_KEY_REGEX.test(mappedKey)) {
      claimedKeys.add(mappedKey);
    }
  }

  const baseSlug = slugifyProfileName(profile.name) || 'ho-so';
  const primaryCandidate = `profiles/${truncateSlug(baseSlug, MAX_PROFILE_SLUG_LENGTH)}.json`;
  if (!claimedKeys.has(primaryCandidate) && R2_SAFE_KEY_REGEX.test(primaryCandidate)) {
    return primaryCandidate;
  }

  const cleanId = profile.id.toLowerCase().replace(/[^a-z0-9]/g, '');
  const shortSuffix = cleanId.slice(-8) || '1';
  const suffixedMaxBase = MAX_PROFILE_SLUG_LENGTH - 1 - shortSuffix.length;
  const suffixedCandidate = `profiles/${truncateSlug(baseSlug, suffixedMaxBase)}-${shortSuffix}.json`;
  if (!claimedKeys.has(suffixedCandidate) && R2_SAFE_KEY_REGEX.test(suffixedCandidate)) {
    return suffixedCandidate;
  }

  for (let counter = 2; ; counter += 1) {
    const numberedSuffix = `${shortSuffix}-${counter}`;
    const numberedMaxBase = MAX_PROFILE_SLUG_LENGTH - 1 - numberedSuffix.length;
    const candidate = `profiles/${truncateSlug(baseSlug, numberedMaxBase)}-${numberedSuffix}.json`;
    if (!claimedKeys.has(candidate) && R2_SAFE_KEY_REGEX.test(candidate)) {
      return candidate;
    }
  }
}

function parseTimestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

/**
 * Deduplicates remote profile entries sharing the same `profile.id`, keeping the newest `updatedAt`
 * with a deterministic lexicographical tie-break on the R2 key.
 */
export function deduplicateRemoteProfiles(entries: RemoteProfileEntry[]): RemoteProfileEntry[] {
  const winnersById = new Map<string, RemoteProfileEntry>();

  for (const entry of entries) {
    const id = entry.profile.id;
    const existing = winnersById.get(id);
    if (!existing) {
      winnersById.set(id, entry);
      continue;
    }

    const candidateMs = parseTimestampMs(entry.profile.updatedAt);
    const existingMs = parseTimestampMs(existing.profile.updatedAt);
    if (
      candidateMs > existingMs ||
      (candidateMs === existingMs && entry.key.localeCompare(existing.key) < 0)
    ) {
      winnersById.set(id, entry);
    }
  }

  return Array.from(winnersById.values());
}

/**
 * Pure Spec §3.2 merge of local profiles against remote R2 profile entries and sync metadata.
 */
export function mergeRemoteProfiles(input: MergeRemoteProfilesInput): MergeRemoteProfilesResult {
  const pendingDeleteIds = new Set(input.syncMeta.pendingDeletes.map((d) => d.profileId));
  const prevKeyById = input.syncMeta.keyByProfileId;
  const dirtySet = new Set(
    input.syncMeta.dirtyProfileIds.filter((id) => !pendingDeleteIds.has(id)),
  );

  const dedupedRemote = deduplicateRemoteProfiles(input.remoteEntries);
  const remoteById = new Map<string, RemoteProfileEntry>();
  for (const entry of dedupedRemote) {
    if (!pendingDeleteIds.has(entry.profile.id)) {
      remoteById.set(entry.profile.id, entry);
    }
  }

  const isSingleStarterPlaceholder =
    input.localProfiles.length === 1 &&
    !hasOwnKey(prevKeyById, input.localProfiles[0].id) &&
    !dirtySet.has(input.localProfiles[0].id) &&
    !pendingDeleteIds.has(input.localProfiles[0].id) &&
    input.localProfiles[0].semesters.length === 0;

  const mergedProfiles: Profile[] = [];
  const nextKeyByProfileId: Record<string, string> = {};
  const nextDirtySet = new Set<string>();
  const newlyQueuedLocalIds: string[] = [];
  const consumedRemoteIds = new Set<string>();

  for (const local of input.localProfiles) {
    if (pendingDeleteIds.has(local.id)) {
      continue;
    }

    if (isSingleStarterPlaceholder && remoteById.size > 0) {
      continue;
    }

    const remote = remoteById.get(local.id);
    if (remote) {
      consumedRemoteIds.add(local.id);

      if (dirtySet.has(local.id)) {
        mergedProfiles.push(local);
        nextDirtySet.add(local.id);
        nextKeyByProfileId[local.id] = hasOwnKey(prevKeyById, local.id)
          ? prevKeyById[local.id]
          : remote.key;
      } else if (!hasOwnKey(prevKeyById, local.id)) {
        const localMs = parseTimestampMs(local.updatedAt);
        const remoteMs = parseTimestampMs(remote.profile.updatedAt);
        nextKeyByProfileId[local.id] = remote.key;
        if (localMs > remoteMs) {
          mergedProfiles.push(local);
          nextDirtySet.add(local.id);
          newlyQueuedLocalIds.push(local.id);
        } else {
          mergedProfiles.push(remote.profile);
        }
      } else {
        mergedProfiles.push(remote.profile);
        nextKeyByProfileId[local.id] = remote.key;
      }
      continue;
    }

    if (dirtySet.has(local.id)) {
      mergedProfiles.push(local);
      nextDirtySet.add(local.id);
      if (hasOwnKey(prevKeyById, local.id)) {
        nextKeyByProfileId[local.id] = prevKeyById[local.id];
      }
    } else if (hasOwnKey(prevKeyById, local.id)) {
      // Previously synced profile no longer present on R2: drop locally and clear mapping.
    } else {
      mergedProfiles.push(local);
      if (local.semesters.length > 0) {
        nextDirtySet.add(local.id);
        newlyQueuedLocalIds.push(local.id);
      }
    }
  }

  for (const [id, remote] of remoteById) {
    if (consumedRemoteIds.has(id)) {
      continue;
    }
    mergedProfiles.push(remote.profile);
    nextKeyByProfileId[id] = remote.key;
  }

  if (mergedProfiles.length === 0) {
    mergedProfiles.push(
      isSingleStarterPlaceholder ? input.localProfiles[0] : createDefaultProfile('Hồ sơ của tôi'),
    );
  }

  const nextActiveProfileId = mergedProfiles.some((p) => p.id === input.activeProfileId)
    ? input.activeProfileId
    : mergedProfiles[0].id;

  return {
    mergedProfiles,
    nextActiveProfileId,
    nextSyncMeta: {
      keyByProfileId: nextKeyByProfileId,
      dirtyProfileIds: Array.from(nextDirtySet),
      pendingDeletes: input.syncMeta.pendingDeletes.map((d) => ({ ...d })),
    },
    newlyQueuedLocalIds,
  };
}
