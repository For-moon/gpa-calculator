import React, { useState } from 'react';
import {
  Cloud,
  Copy,
  FileJson,
  GraduationCap,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { useTheme } from '../state/useTheme';
import { type R2SyncStatus, useWorkspaceStore } from '../state/useWorkspaceStore';

export type TopBarProps = {
  onOpenScaleModal: () => void;
  onOpenJsonModal: () => void;
  onOpenR2Modal?: () => void;
  r2Configured?: boolean;
};

type InlineMode = 'none' | 'create' | 'rename' | 'confirm-delete';

function getR2SyncBadgeProps(status: R2SyncStatus): {
  label: string;
  className: string;
} {
  if (status === 'pulling') {
    return { label: 'Đang tải R2...', className: 'badge badge-accent' };
  }
  if (status === 'saving') {
    return { label: 'Đang lưu R2...', className: 'badge badge-accent' };
  }
  if (status === 'error') {
    return { label: 'Lỗi đồng bộ R2', className: 'badge badge-danger' };
  }
  return { label: 'Đã đồng bộ R2', className: 'badge badge-success' };
}

/**
 * Application header with page title, multi-profile management controls,
 * modal triggers (grading scale, JSON export/import, Cloudflare R2), and dismissible storage alerts.
 */
export function TopBar({
  onOpenScaleModal,
  onOpenJsonModal,
  onOpenR2Modal,
  r2Configured = false,
}: TopBarProps) {
  const {
    workspace,
    activeProfile,
    storageError,
    clearStorageError,
    actions,
    r2Sync,
  } = useWorkspaceStore();
  const { theme, toggleTheme } = useTheme();

  const [inlineMode, setInlineMode] = useState<InlineMode>('none');
  const [nameInput, setNameInput] = useState('');
  const [inlineError, setInlineError] = useState<string | null>(null);

  const canDeleteProfile = workspace.profiles.length > 1;
  const isR2Ready = r2Configured || r2Sync.enabled;
  const syncBadge = getR2SyncBadgeProps(r2Sync.status);
  const isActiveProfileSyncedToR2 =
    isR2Ready &&
    Object.prototype.hasOwnProperty.call(
      r2Sync.keyByProfileId,
      activeProfile.id,
    ) &&
    Boolean(r2Sync.keyByProfileId[activeProfile.id]);

  const closeInline = () => {
    setInlineMode('none');
    setNameInput('');
    setInlineError(null);
  };

  const openCreateForm = () => {
    if (inlineMode === 'create') {
      closeInline();
      return;
    }
    setInlineMode('create');
    setNameInput('');
    setInlineError(null);
  };

  const openRenameForm = () => {
    if (inlineMode === 'rename') {
      closeInline();
      return;
    }
    setInlineMode('rename');
    setNameInput(activeProfile.name);
    setInlineError(null);
  };

  const openDeleteConfirm = () => {
    if (!canDeleteProfile) {
      return;
    }
    if (inlineMode === 'confirm-delete') {
      closeInline();
      return;
    }
    setInlineMode('confirm-delete');
    setInlineError(null);
  };

  const handleSubmitName = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setInlineError('Tên hồ sơ không được để trống.');
      return;
    }

    if (inlineMode === 'create') {
      actions.createProfile(trimmed);
    } else if (inlineMode === 'rename') {
      actions.renameProfile(activeProfile.id, trimmed);
    }
    closeInline();
  };

  const handleConfirmDelete = () => {
    actions.deleteProfile(activeProfile.id);
    closeInline();
  };

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="topbar-brand">
          <h1 className="topbar-title">
            <GraduationCap size={22} aria-hidden="true" />
            <span>Tính GPA Đại học</span>
          </h1>
          <p className="topbar-subtitle">
            Quy đổi hệ 10 → 4 · Bản riêng tư Cloudflare R2
          </p>
        </div>

        <div className="topbar-controls">
          <div className="topbar-profile-group">
            <label htmlFor="profile-switcher" className="sr-only">
              Chọn hồ sơ
            </label>
            <select
              id="profile-switcher"
              aria-label="Chọn hồ sơ"
              className="select"
              value={activeProfile.id}
              onChange={(e) => {
                closeInline();
                actions.switchProfile(e.target.value);
              }}
            >
              {workspace.profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="btn btn-sm"
              onClick={openCreateForm}
            >
              <Plus size={15} aria-hidden="true" />
              <span>+ Hồ sơ mới</span>
            </button>

            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Đổi tên hồ sơ"
              onClick={openRenameForm}
            >
              <Pencil size={14} aria-hidden="true" />
              <span>Đổi tên</span>
            </button>

            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Nhân bản hồ sơ"
              onClick={() => {
                closeInline();
                actions.duplicateProfile(activeProfile.id);
              }}
            >
              <Copy size={14} aria-hidden="true" />
              <span>Nhân bản</span>
            </button>

            <button
              type="button"
              className="btn btn-sm btn-danger"
              aria-label="Xóa hồ sơ"
              disabled={!canDeleteProfile}
              title={
                canDeleteProfile
                  ? 'Xóa hồ sơ đang chọn'
                  : 'Không thể xóa hồ sơ cuối cùng'
              }
              onClick={openDeleteConfirm}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Xóa</span>
            </button>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Chuyển đổi giao diện sáng / tối"
              aria-pressed={theme === 'dark'}
              title={
                theme === 'dark'
                  ? 'Chuyển sang giao diện sáng'
                  : 'Chuyển sang giao diện tối'
              }
              onClick={toggleTheme}
            >
              {theme === 'dark' ? (
                <Sun size={15} aria-hidden="true" />
              ) : (
                <Moon size={15} aria-hidden="true" />
              )}
              <span>{theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối'}</span>
            </button>

            <button
              type="button"
              className="btn btn-sm"
              onClick={onOpenScaleModal}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>Thang điểm (10 → 4)</span>
            </button>

            {onOpenR2Modal && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={onOpenR2Modal}
              >
                <Cloud size={15} aria-hidden="true" />
                <span>Cloudflare R2</span>
                <span
                  className={
                    isR2Ready ? 'badge badge-success' : 'badge badge-warning'
                  }
                >
                  {isR2Ready ? 'Sẵn sàng' : 'Chưa cấu hình'}
                </span>
              </button>
            )}

            {isR2Ready && (
              <>
                <span className={syncBadge.className} role="status">
                  {syncBadge.label}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={r2Sync.status === 'pulling'}
                  onClick={() => void r2Sync.syncNow()}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  <span>Làm mới R2</span>
                </button>
              </>
            )}

            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={onOpenJsonModal}
            >
              <FileJson size={15} aria-hidden="true" />
              <span>Xuất / Nhập JSON</span>
            </button>
          </div>
        </div>
      </div>

      {(inlineMode === 'create' || inlineMode === 'rename') && (
        <form
          className="topbar-inline-form"
          noValidate
          onSubmit={handleSubmitName}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              closeInline();
            }
          }}
        >
          <label htmlFor="profile-name-input" className="field-label" style={{ marginBottom: 0 }}>
            {inlineMode === 'create' ? 'Tên hồ sơ mới:' : 'Tên mới:'}
          </label>
          <input
            id="profile-name-input"
            type="text"
            className="input input-compact"
            placeholder="Ví dụ: Công nghệ thông tin K67"
            value={nameInput}
            onChange={(e) => {
              setNameInput(e.target.value);
              if (inlineError) setInlineError(null);
            }}
            autoFocus
          />
          <button type="submit" className="btn btn-sm btn-primary">
            {inlineMode === 'create' ? 'Tạo hồ sơ' : 'Lưu tên'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={closeInline}
          >
            Hủy
          </button>
          {inlineError && (
            <span role="alert" style={{ color: 'var(--danger)', fontSize: '0.8125rem' }}>
              {inlineError}
            </span>
          )}
        </form>
      )}

      {inlineMode === 'confirm-delete' && (
        <div
          className="topbar-inline-form"
          role="region"
          aria-label="Xác nhận xóa hồ sơ"
        >
          <span className="muted-text">
            {isActiveProfileSyncedToR2 ? (
              <>
                Xóa vĩnh viễn hồ sơ &quot;<strong>{activeProfile.name}</strong>&quot; (bao gồm tệp trên R2)?
              </>
            ) : (
              <>
                Bạn có chắc chắn muốn xóa hồ sơ <strong>{activeProfile.name}</strong>?
              </>
            )}
          </span>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={handleConfirmDelete}
          >
            Xác nhận xóa
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={closeInline}
          >
            Hủy
          </button>
        </div>
      )}

      {storageError && (
        <div className="alert alert-danger storage-banner" role="alert">
          <span>{storageError}</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="Đóng thông báo lỗi lưu trữ"
            onClick={clearStorageError}
          >
            <X size={14} aria-hidden="true" />
            <span>Đóng</span>
          </button>
        </div>
      )}

      {r2Sync.error && (
        <div className="alert alert-danger storage-banner" role="alert">
          <span>{r2Sync.error}</span>
          <div className="row-wrap">
            <button
              type="button"
              className="btn btn-sm"
              disabled={r2Sync.status === 'pulling'}
              onClick={() => void r2Sync.syncNow()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Thử lại</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Đóng thông báo lỗi đồng bộ R2"
              onClick={r2Sync.clearError}
            >
              <X size={14} aria-hidden="true" />
              <span>Đóng</span>
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
