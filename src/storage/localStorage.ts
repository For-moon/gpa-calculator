import type { AppWorkspace } from '../engine/types';
import { sanitizeWorkspace, validateImportedPayload } from '../engine/validation';
import type { SaveResult, StorageAdapter } from './adapter';

export const WORKSPACE_STORAGE_KEY = 'gpa_calc_workspace_v1';

function isQuotaExceededError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return (
      error.name === 'QuotaExceededError' ||
      error.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      error.code === 22 ||
      error.code === 1014
    );
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'QuotaExceededError'
  );
}

/**
 * Browser localStorage implementation of StorageAdapter with schema validation and safe error handling.
 */
export class LocalStorageAdapter implements StorageAdapter {
  private readonly storageKey: string;

  constructor(storageKey: string = WORKSPACE_STORAGE_KEY) {
    this.storageKey = storageKey;
  }

  async loadWorkspace(): Promise<AppWorkspace | null> {
    try {
      if (typeof globalThis.localStorage === 'undefined') {
        return null;
      }

      const raw = globalThis.localStorage.getItem(this.storageKey);
      if (!raw) {
        return null;
      }

      const validated = validateImportedPayload(raw);
      if (validated.ok && validated.kind === 'workspace') {
        return validated.workspace;
      }

      return null;
    } catch {
      return null;
    }
  }

  async saveWorkspace(workspace: AppWorkspace): Promise<SaveResult> {
    try {
      if (typeof globalThis.localStorage === 'undefined') {
        return {
          ok: false,
          error: 'Trình duyệt không hỗ trợ bộ nhớ cục bộ (localStorage).',
        };
      }

      const sanitized = sanitizeWorkspace(workspace);
      globalThis.localStorage.setItem(this.storageKey, JSON.stringify(sanitized));
      return { ok: true };
    } catch (error) {
      if (isQuotaExceededError(error)) {
        return {
          ok: false,
          error:
            'Bộ nhớ trình duyệt (localStorage) đã đầy, không thể lưu dữ liệu. Vui lòng xuất JSON để sao lưu hoặc xóa bớt hồ sơ.',
        };
      }

      return {
        ok: false,
        error: 'Không thể lưu dữ liệu vào bộ nhớ trình duyệt (localStorage).',
      };
    }
  }
}
