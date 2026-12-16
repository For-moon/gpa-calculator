import type { AppWorkspace } from '../engine/types';

export type SaveResult = { ok: true } | { ok: false; error: string };

export interface StorageAdapter {
  loadWorkspace(): Promise<AppWorkspace | null>;
  saveWorkspace(workspace: AppWorkspace): Promise<SaveResult>;
}
