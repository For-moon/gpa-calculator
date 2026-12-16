import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, createSampleSemesters } from '../engine/presets';
import type { Profile } from '../engine/types';
import {
  allocateProfileR2Key,
  areKeyMapsEqual,
  collectRemoteProfileEntries,
  deduplicateRemoteProfiles,
  extractSyncErrorMessage,
  loadR2SyncMeta,
  mergeRemoteProfiles,
  R2_SAFE_KEY_REGEX,
  R2_SYNC_META_STORAGE_KEY,
  rebindExclusiveProfileKey,
  saveR2SyncMeta,
  type R2SyncMeta,
} from './r2Sync';
import type { R2LoadedPayload } from './r2Client';

function makeProfile(overrides: Partial<Profile> & { id: string }): Profile {
  const base = createDefaultProfile(overrides.name ?? 'Hồ sơ mẫu');
  return {
    ...base,
    updatedAt: '2026-12-16T00:00:00.000Z',
    ...overrides,
  };
}

function emptyMeta(): R2SyncMeta {
  return {
    keyByProfileId: {},
    dirtyProfileIds: [],
    pendingDeletes: [],
  };
}

describe('r2Sync metadata persistence', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('round-trips R2SyncMeta through localStorage', () => {
    const meta: R2SyncMeta = {
      keyByProfileId: {
        'profile-1': 'profiles/kinh-te.json',
        'profile-2': 'profiles/cntt.json',
      },
      dirtyProfileIds: ['profile-2'],
      pendingDeletes: [{ profileId: 'profile-3', key: 'profiles/old.json' }],
    };

    saveR2SyncMeta(meta);
    expect(localStorage.getItem(R2_SYNC_META_STORAGE_KEY)).not.toBeNull();
    expect(loadR2SyncMeta()).toEqual(meta);
  });

  it('returns clean empty metadata on missing, corrupt JSON, or malformed fields', () => {
    expect(loadR2SyncMeta()).toEqual(emptyMeta());

    localStorage.setItem(R2_SYNC_META_STORAGE_KEY, '{corrupted json');
    expect(loadR2SyncMeta()).toEqual(emptyMeta());

    localStorage.setItem(R2_SYNC_META_STORAGE_KEY, 'null');
    expect(loadR2SyncMeta()).toEqual(emptyMeta());

    localStorage.setItem(R2_SYNC_META_STORAGE_KEY, '[]');
    expect(loadR2SyncMeta()).toEqual(emptyMeta());

    localStorage.setItem(
      R2_SYNC_META_STORAGE_KEY,
      JSON.stringify({
        keyByProfileId: {
          valid: 'profiles/valid.json',
          invalidKey: '../escape.json',
          notAString: 123,
        },
        dirtyProfileIds: ['p1', '', 42, 'p1'],
        pendingDeletes: [
          { profileId: 'p2', key: 'profiles/p2.json' },
          { profileId: '', key: 'profiles/bad.json' },
          { profileId: 'p3', key: '../bad.json' },
          null,
        ],
      }),
    );

    expect(loadR2SyncMeta()).toEqual({
      keyByProfileId: { valid: 'profiles/valid.json' },
      dirtyProfileIds: ['p1'],
      pendingDeletes: [{ profileId: 'p2', key: 'profiles/p2.json' }],
    });
  });

  it('never throws when storage getItem/setItem fails', () => {
    const failingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    } as unknown as Storage;

    expect(loadR2SyncMeta(failingStorage)).toEqual(emptyMeta());
    expect(() => saveR2SyncMeta(emptyMeta(), failingStorage)).not.toThrow();
  });
});

describe('allocateProfileR2Key', () => {
  it('reuses existing valid keyByProfileId[id] on rename', () => {
    const profile = makeProfile({ id: 'p-1', name: 'Tên mới hoàn toàn' });
    const key = allocateProfileR2Key(
      profile,
      { 'p-1': 'profiles/ten-cu.json' },
      ['profiles/ten-cu.json'],
    );
    expect(key).toBe('profiles/ten-cu.json');
  });

  it('assigns profiles/<slug>.json when free', () => {
    const profile = makeProfile({ id: 'p-abc123', name: 'Kỹ thuật phần mềm' });
    const key = allocateProfileR2Key(profile, {}, []);
    expect(key).toBe('profiles/ky-thuat-phan-mem.json');
    expect(R2_SAFE_KEY_REGEX.test(key)).toBe(true);
  });

  it('appends sanitized short suffix from profile.id when profiles/<slug>.json is taken', () => {
    const profile = makeProfile({ id: 'profile-550e8400-e29b-41d4-a716-4466554499ab', name: 'Hồ sơ' });
    const key = allocateProfileR2Key(profile, {}, ['profiles/ho-so.json']);
    expect(key).toMatch(/^profiles\/ho-so-[a-z0-9]+\.json$/);
    expect(key).not.toBe('profiles/ho-so.json');
    expect(R2_SAFE_KEY_REGEX.test(key)).toBe(true);
  });

  it('falls back to numeric suffix if slug + shortSuffix is also taken and keeps key <= 200 chars', () => {
    const longName = 'Sinh viên '.repeat(40);
    const profile = makeProfile({ id: 'profile-abcd1234', name: longName });
    const firstKey = allocateProfileR2Key(profile, {}, []);
    expect(firstKey.length).toBeLessThanOrEqual(200);
    expect(R2_SAFE_KEY_REGEX.test(firstKey)).toBe(true);

    const secondKey = allocateProfileR2Key(profile, {}, [firstKey]);
    expect(secondKey).not.toBe(firstKey);
    expect(secondKey.length).toBeLessThanOrEqual(200);
    expect(R2_SAFE_KEY_REGEX.test(secondKey)).toBe(true);

    const thirdKey = allocateProfileR2Key(profile, {}, [firstKey, secondKey]);
    expect(thirdKey).not.toBe(firstKey);
    expect(thirdKey).not.toBe(secondKey);
    expect(thirdKey.length).toBeLessThanOrEqual(200);
    expect(R2_SAFE_KEY_REGEX.test(thirdKey)).toBe(true);
  });
});

describe('deduplicateRemoteProfiles', () => {
  it('retains the entry with newer updatedAt when multiple R2 keys share profile.id', () => {
    const older = makeProfile({
      id: 'p-1',
      name: 'Cũ',
      updatedAt: '2026-12-16T01:00:00.000Z',
    });
    const newer = makeProfile({
      id: 'p-1',
      name: 'Mới',
      updatedAt: '2026-12-16T02:00:00.000Z',
    });
    const other = makeProfile({
      id: 'p-2',
      name: 'Khác',
      updatedAt: '2026-12-16T01:30:00.000Z',
    });

    const deduped = deduplicateRemoteProfiles([
      { key: 'profiles/old-copy.json', profile: older },
      { key: 'profiles/other.json', profile: other },
      { key: 'profiles/new-copy.json', profile: newer },
    ]);

    expect(deduped).toHaveLength(2);
    expect(deduped.find((e) => e.profile.id === 'p-1')).toEqual({
      key: 'profiles/new-copy.json',
      profile: newer,
    });
    expect(deduped.find((e) => e.profile.id === 'p-2')).toEqual({
      key: 'profiles/other.json',
      profile: other,
    });
  });

  it('tie-breaks deterministically when updatedAt timestamps are identical', () => {
    const a = makeProfile({ id: 'p-1', name: 'A', updatedAt: '2026-12-16T02:00:00.000Z' });
    const b = makeProfile({ id: 'p-1', name: 'B', updatedAt: '2026-12-16T02:00:00.000Z' });

    const firstOrder = deduplicateRemoteProfiles([
      { key: 'profiles/b.json', profile: b },
      { key: 'profiles/a.json', profile: a },
    ]);
    const secondOrder = deduplicateRemoteProfiles([
      { key: 'profiles/a.json', profile: a },
      { key: 'profiles/b.json', profile: b },
    ]);

    expect(firstOrder[0].key).toBe(secondOrder[0].key);
  });
});

describe('mergeRemoteProfiles', () => {
  it('replaces empty unedited local starter "Hồ sơ của tôi" when remote profiles exist', () => {
    const starter = createDefaultProfile('Hồ sơ của tôi');
    const remote = makeProfile({
      id: 'remote-1',
      name: 'Khoa học máy tính',
      semesters: createSampleSemesters(),
    });

    const result = mergeRemoteProfiles({
      localProfiles: [starter],
      activeProfileId: starter.id,
      remoteEntries: [{ key: 'profiles/khmt.json', profile: remote }],
      syncMeta: emptyMeta(),
    });

    expect(result.mergedProfiles).toEqual([remote]);
    expect(result.nextActiveProfileId).toBe('remote-1');
    expect(result.nextSyncMeta).toEqual({
      keyByProfileId: { 'remote-1': 'profiles/khmt.json' },
      dirtyProfileIds: [],
      pendingDeletes: [],
    });
    expect(result.newlyQueuedLocalIds).toEqual([]);
  });

  it('retains non-empty local-only profile and queues it in dirtyProfileIds and newlyQueuedLocalIds', () => {
    const localOnly = makeProfile({
      id: 'local-1',
      name: 'Hồ sơ cục bộ',
      semesters: createSampleSemesters(),
    });
    const remote = makeProfile({
      id: 'remote-1',
      name: 'Hồ sơ R2',
      semesters: createSampleSemesters(),
    });

    const result = mergeRemoteProfiles({
      localProfiles: [localOnly],
      activeProfileId: 'local-1',
      remoteEntries: [{ key: 'profiles/r2.json', profile: remote }],
      syncMeta: emptyMeta(),
    });

    expect(result.mergedProfiles.map((p) => p.id)).toEqual(['local-1', 'remote-1']);
    expect(result.nextActiveProfileId).toBe('local-1');
    expect(result.newlyQueuedLocalIds).toEqual(['local-1']);
    expect(result.nextSyncMeta.dirtyProfileIds).toEqual(['local-1']);
    expect(result.nextSyncMeta.keyByProfileId).toEqual({ 'remote-1': 'profiles/r2.json' });
  });

  it('resolves unmapped ID collision by updatedAt (local newer wins & queues; remote newer/equal wins & binds)', () => {
    const localNewer = makeProfile({
      id: 'col-1',
      name: 'Local Newer',
      updatedAt: '2026-12-16T05:00:00.000Z',
    });
    const remoteOlder = makeProfile({
      id: 'col-1',
      name: 'Remote Older',
      updatedAt: '2026-12-16T04:00:00.000Z',
    });

    const localOlder = makeProfile({
      id: 'col-2',
      name: 'Local Older',
      updatedAt: '2026-12-16T03:00:00.000Z',
    });
    const remoteNewer = makeProfile({
      id: 'col-2',
      name: 'Remote Newer',
      updatedAt: '2026-12-16T04:00:00.000Z',
    });

    const result = mergeRemoteProfiles({
      localProfiles: [localNewer, localOlder],
      activeProfileId: 'col-1',
      remoteEntries: [
        { key: 'profiles/col-1.json', profile: remoteOlder },
        { key: 'profiles/col-2.json', profile: remoteNewer },
      ],
      syncMeta: emptyMeta(),
    });

    expect(result.mergedProfiles).toEqual([localNewer, remoteNewer]);
    expect(result.newlyQueuedLocalIds).toEqual(['col-1']);
    expect(result.nextSyncMeta.dirtyProfileIds).toEqual(['col-1']);
    expect(result.nextSyncMeta.keyByProfileId['col-2']).toBe('profiles/col-2.json');
  });

  it('keeps dirty local profile over newer remote profile and keeps it in dirtyProfileIds', () => {
    const dirtyLocal = makeProfile({
      id: 'p-dirty',
      name: 'Local Unsynced Edit',
      updatedAt: '2026-12-16T01:00:00.000Z',
    });
    const remote = makeProfile({
      id: 'p-dirty',
      name: 'Remote Edit',
      updatedAt: '2026-12-16T09:00:00.000Z',
    });

    const result = mergeRemoteProfiles({
      localProfiles: [dirtyLocal],
      activeProfileId: 'p-dirty',
      remoteEntries: [{ key: 'profiles/dirty.json', profile: remote }],
      syncMeta: {
        keyByProfileId: { 'p-dirty': 'profiles/dirty.json' },
        dirtyProfileIds: ['p-dirty'],
        pendingDeletes: [],
      },
    });

    expect(result.mergedProfiles).toEqual([dirtyLocal]);
    expect(result.nextSyncMeta.dirtyProfileIds).toEqual(['p-dirty']);
    expect(result.newlyQueuedLocalIds).toEqual([]);
  });

  it('excludes pendingDeletes even if still present remotely or locally', () => {
    const deletedProfile = makeProfile({ id: 'p-del', name: 'Sắp xóa' });
    const keptRemote = makeProfile({ id: 'p-keep', name: 'Giữ lại' });

    const result = mergeRemoteProfiles({
      localProfiles: [deletedProfile],
      activeProfileId: 'p-del',
      remoteEntries: [
        { key: 'profiles/del.json', profile: deletedProfile },
        { key: 'profiles/keep.json', profile: keptRemote },
      ],
      syncMeta: {
        keyByProfileId: {},
        dirtyProfileIds: ['p-del'],
        pendingDeletes: [{ profileId: 'p-del', key: 'profiles/del.json' }],
      },
    });

    expect(result.mergedProfiles).toEqual([keptRemote]);
    expect(result.nextActiveProfileId).toBe('p-keep');
    expect(result.nextSyncMeta.pendingDeletes).toEqual([
      { profileId: 'p-del', key: 'profiles/del.json' },
    ]);
    expect(result.nextSyncMeta.dirtyProfileIds).toEqual([]);
  });

  it('removes clean previously synced profile deleted remotely and updates activeProfileId fallback', () => {
    const cleanSynced = makeProfile({ id: 'p-synced', name: 'Đã xóa trên R2' });
    const remaining = makeProfile({ id: 'p-rem', name: 'Còn lại' });

    const result = mergeRemoteProfiles({
      localProfiles: [cleanSynced, remaining],
      activeProfileId: 'p-synced',
      remoteEntries: [{ key: 'profiles/rem.json', profile: remaining }],
      syncMeta: {
        keyByProfileId: {
          'p-synced': 'profiles/synced.json',
          'p-rem': 'profiles/rem.json',
        },
        dirtyProfileIds: [],
        pendingDeletes: [],
      },
    });

    expect(result.mergedProfiles).toEqual([remaining]);
    expect(result.nextActiveProfileId).toBe('p-rem');
    expect(result.nextSyncMeta.keyByProfileId).toEqual({
      'p-rem': 'profiles/rem.json',
    });
  });

  it('replaces clean synced profile with remote copy when remote exists', () => {
    const localClean = makeProfile({
      id: 'p-1',
      name: 'Cũ',
      updatedAt: '2026-12-16T01:00:00.000Z',
    });
    const remoteUpdated = makeProfile({
      id: 'p-1',
      name: 'Mới từ máy khác',
      updatedAt: '2026-12-16T02:00:00.000Z',
    });

    const result = mergeRemoteProfiles({
      localProfiles: [localClean],
      activeProfileId: 'p-1',
      remoteEntries: [{ key: 'profiles/moi.json', profile: remoteUpdated }],
      syncMeta: {
        keyByProfileId: { 'p-1': 'profiles/cu.json' },
        dirtyProfileIds: [],
        pendingDeletes: [],
      },
    });

    expect(result.mergedProfiles).toEqual([remoteUpdated]);
    expect(result.nextSyncMeta.keyByProfileId).toEqual({
      'p-1': 'profiles/moi.json',
    });
  });

  it('yields 1 local starter "Hồ sơ của tôi" without queuing upload when merged profiles is empty', () => {
    const deletedRemotely = makeProfile({ id: 'p-gone', name: 'Đã mất' });

    const result = mergeRemoteProfiles({
      localProfiles: [deletedRemotely],
      activeProfileId: 'p-gone',
      remoteEntries: [],
      syncMeta: {
        keyByProfileId: { 'p-gone': 'profiles/gone.json' },
        dirtyProfileIds: [],
        pendingDeletes: [],
      },
    });

    expect(result.mergedProfiles).toHaveLength(1);
    expect(result.mergedProfiles[0].name).toBe('Hồ sơ của tôi');
    expect(result.mergedProfiles[0].semesters).toEqual([]);
    expect(result.nextActiveProfileId).toBe(result.mergedProfiles[0].id);
    expect(result.newlyQueuedLocalIds).toEqual([]);
    expect(result.nextSyncMeta).toEqual(emptyMeta());
  });
});

describe('r2Sync pure coordinator helpers', () => {
  it('areKeyMapsEqual compares maps regardless of key insertion order', () => {
    expect(
      areKeyMapsEqual(
        { p1: 'profiles/a.json', p2: 'profiles/b.json' },
        { p2: 'profiles/b.json', p1: 'profiles/a.json' },
      ),
    ).toBe(true);
    expect(
      areKeyMapsEqual({ p1: 'profiles/a.json' }, { p1: 'profiles/b.json' }),
    ).toBe(false);
    expect(
      areKeyMapsEqual({ p1: 'profiles/a.json' }, { p1: 'profiles/a.json', p2: 'profiles/b.json' }),
    ).toBe(false);
  });

  it('rebindExclusiveProfileKey exclusively maps profileId to key and removes duplicate reverse mappings', () => {
    const rebound = rebindExclusiveProfileKey(
      { p1: 'profiles/shared.json', p2: 'profiles/p2.json', p3: 'profiles/old.json' },
      'p3',
      'profiles/shared.json',
    );
    expect(rebound).toEqual({
      p2: 'profiles/p2.json',
      p3: 'profiles/shared.json',
    });
  });

  it('extractSyncErrorMessage returns non-empty Error message or fallback', () => {
    expect(extractSyncErrorMessage(new Error('Lỗi mạng'), 'Fallback')).toBe('Lỗi mạng');
    expect(extractSyncErrorMessage(new Error('   '), 'Fallback')).toBe('Fallback');
    expect(extractSyncErrorMessage('string error', 'Fallback')).toBe('Fallback');
  });

  it('collectRemoteProfileEntries gathers valid profiles, surfaces rejections, and preserves clean local profiles on fetch failure', () => {
    const cleanLocal = makeProfile({ id: 'p-clean', name: 'Clean Local' });
    const remoteValid = makeProfile({ id: 'p-remote', name: 'Remote Valid' });

    const candidates = [
      { key: 'profiles/clean.json' },
      { key: 'profiles/valid.json' },
      { key: 'profiles/ws.json' },
    ];
    const settled: PromiseSettledResult<R2LoadedPayload>[] = [
      { status: 'rejected', reason: new Error('500 failed') },
      {
        status: 'fulfilled',
        value: {
          key: 'profiles/valid.json',
          result: { ok: true, kind: 'profile', profile: remoteValid },
        },
      },
      {
        status: 'fulfilled',
        value: {
          key: 'profiles/ws.json',
          result: {
            ok: true,
            kind: 'workspace',
            workspace: {
              schemaVersion: 1,
              activeProfileId: remoteValid.id,
              profiles: [remoteValid],
            },
          },
        },
      },
    ];

    const { remoteEntries, warnings } = collectRemoteProfileEntries(
      candidates,
      settled,
      {
        schemaVersion: 1,
        activeProfileId: cleanLocal.id,
        profiles: [cleanLocal],
      },
      {
        keyByProfileId: { 'p-clean': 'profiles/clean.json' },
        dirtyProfileIds: [],
        pendingDeletes: [],
      },
      ['Pre-existing flush error'],
    );

    expect(warnings).toEqual([
      'Pre-existing flush error',
      'profiles/clean.json: 500 failed',
    ]);
    expect(remoteEntries).toEqual([
      { key: 'profiles/valid.json', profile: remoteValid },
      { key: 'profiles/clean.json', profile: cleanLocal },
    ]);
  });
});
