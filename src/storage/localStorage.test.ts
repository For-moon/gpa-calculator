import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, createSampleSemesters } from '../engine/presets';
import type { AppWorkspace } from '../engine/types';
import { LocalStorageAdapter, WORKSPACE_STORAGE_KEY } from './localStorage';

function makeWorkspace(): AppWorkspace {
  const profile = createDefaultProfile('Hồ sơ test');
  profile.semesters = createSampleSemesters();
  return {
    schemaVersion: 1,
    activeProfileId: profile.id,
    profiles: [profile],
  };
}

describe('LocalStorageAdapter', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('round-trips AppWorkspace through localStorage', async () => {
    const adapter = new LocalStorageAdapter();
    const workspace = makeWorkspace();

    const saveResult = await adapter.saveWorkspace(workspace);
    expect(saveResult).toEqual({ ok: true });
    expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).not.toBeNull();

    const loaded = await adapter.loadWorkspace();
    expect(loaded).toEqual(workspace);
  });

  it('returns null when storage is empty', async () => {
    const adapter = new LocalStorageAdapter();
    const loaded = await adapter.loadWorkspace();
    expect(loaded).toBeNull();
  });

  it('returns null on corrupted JSON or invalid schema in localStorage without throwing', async () => {
    const adapter = new LocalStorageAdapter();

    localStorage.setItem(WORKSPACE_STORAGE_KEY, '{corrupted json');
    await expect(adapter.loadWorkspace()).resolves.toBeNull();

    localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({ schemaVersion: 99, profiles: [] }));
    await expect(adapter.loadWorkspace()).resolves.toBeNull();

    localStorage.setItem(
      WORKSPACE_STORAGE_KEY,
      '{"schemaVersion":1,"activeProfileId":"p1","__proto__":{"polluted":true},"profiles":[]}',
    );
    await expect(adapter.loadWorkspace()).resolves.toBeNull();
  });

  it('returns null when getItem throws an error', async () => {
    const adapter = new LocalStorageAdapter();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });

    await expect(adapter.loadWorkspace()).resolves.toBeNull();
  });

  it('returns { ok: false, error } when setItem throws QuotaExceededError', async () => {
    const adapter = new LocalStorageAdapter();
    const workspace = makeWorkspace();

    const quotaError = new DOMException('Quota exceeded', 'QuotaExceededError');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw quotaError;
    });

    const result = await adapter.saveWorkspace(workspace);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });
});
