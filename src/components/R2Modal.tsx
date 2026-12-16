import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  Download,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { Profile } from '../engine/types';
import { exportProfileJson, exportWorkspaceJson } from '../engine/validation';
import { isR2Configured, R2_CONFIG, type R2Config } from '../r2.config';
import { useWorkspaceStore } from '../state/useWorkspaceStore';
import {
  createR2Client,
  type R2Client,
  type R2LoadedPayload,
  type R2ObjectInfo,
  type R2ObjectKind,
} from '../storage/r2Client';
import { hasOwnKey, R2_SAFE_KEY_REGEX } from '../storage/r2Sync';
import { slugifyProfileName } from './slugify';

export type R2ModalProps = {
  isOpen: boolean;
  onClose: () => void;
  config?: R2Config;
  client?: R2Client;
};

type SaveScope = 'profile' | 'workspace';

type PendingSaveConfirm = {
  scope: SaveScope;
  key: string;
};

type PendingRowAction = {
  key: string;
  action: 'overwrite' | 'delete';
};

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return 'Đã xảy ra lỗi không xác định khi kết nối tới Cloudflare R2.';
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUploadedDate(iso: string): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) {
    return iso;
  }
  return new Date(timestamp).toLocaleString('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function getKindBadge(kind: R2ObjectKind): { label: string; className: string } {
  if (kind === 'profile') {
    return { label: 'Hồ sơ', className: 'badge badge-accent' };
  }
  if (kind === 'workspace') {
    return { label: 'Workspace', className: 'badge badge-success' };
  }
  return { label: 'JSON', className: 'badge' };
}

function UnconfiguredNotice() {
  return (
    <div className="alert alert-warning" role="status">
      <strong>Cloudflare R2 chưa được cấu hình</strong>
      <p style={{ margin: '0.45rem 0 0' }}>
        Để bật tính năng lưu và tải dữ liệu riêng tư qua Cloudflare R2, vui lòng
        làm theo hướng dẫn từng bước trong tệp{' '}
        <code className="r2-code">HUONG_DAN_R2.md</code>:
      </p>
      <ol className="alert-list">
        <li>
          Tạo R2 bucket và đặt mã bí mật <code className="r2-code">SYNC_TOKEN</code>,
          sau đó chạy <code className="r2-code">deploy-worker.bat</code>.
        </li>
        <li>
          Điền <code className="r2-code">workerUrl</code> và{' '}
          <code className="r2-code">syncToken</code> vào tệp{' '}
          <code className="r2-code">src/r2.config.ts</code> (hoặc khai báo trong{' '}
          <code className="r2-code">.env.local</code>).
        </li>
      </ol>
    </div>
  );
}

type LoadedPayloadPreviewProps = {
  payload: R2LoadedPayload;
  activeProfile: Profile;
  matchedProfile?: Profile;
  onImportProfile: (mode: 'new' | 'overwrite') => void;
  onImportWorkspace: () => void;
  onCancel: () => void;
};

function LoadedPayloadPreview({
  payload,
  activeProfile,
  matchedProfile,
  onImportProfile,
  onImportWorkspace,
  onCancel,
}: LoadedPayloadPreviewProps) {
  if (payload.result.kind === 'profile') {
    const remoteProfile = payload.result.profile;
    const totalCourses = remoteProfile.semesters.reduce(
      (sum, sem) => sum + sem.courses.length,
      0,
    );

    return (
      <div className="alert alert-success">
        <div className="row-wrap">
          <Check size={16} aria-hidden="true" />
          <strong>
            Hồ sơ từ R2 (<code className="r2-code">{payload.key}</code>) sẵn sàng nhập
          </strong>
        </div>
        <p style={{ margin: '0.4rem 0' }}>
          Tên hồ sơ: <strong>{remoteProfile.name}</strong> ·{' '}
          <span className="num">{remoteProfile.semesters.length} học kỳ</span> ·{' '}
          <span className="num">{totalCourses} môn học</span>
        </p>
        <p className="muted-text" style={{ marginBottom: '0.6rem' }}>
          {matchedProfile
            ? `Tìm thấy hồ sơ trùng mã "${matchedProfile.name}". Bạn có thể ghi đè hoặc thêm thành hồ sơ mới.`
            : `Chọn "Ghi đè hồ sơ hiện tại" để thay thế hồ sơ đang mở (${activeProfile.name}), hoặc thêm thành hồ sơ mới.`}
        </p>
        <div className="row-wrap">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => onImportProfile('new')}
          >
            Thêm thành hồ sơ mới
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onImportProfile('overwrite')}
          >
            {matchedProfile ? 'Ghi đè hồ sơ trùng' : 'Ghi đè hồ sơ hiện tại'}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
            Hủy
          </button>
        </div>
      </div>
    );
  }

  const remoteWorkspace = payload.result.workspace;
  return (
    <div className="alert alert-warning">
      <div className="row-wrap">
        <Check size={16} aria-hidden="true" />
        <strong>
          Gói dữ liệu Workspace từ R2 (<code className="r2-code">{payload.key}</code>) hợp lệ
        </strong>
      </div>
      <p style={{ margin: '0.4rem 0' }}>
        Bao gồm <strong className="num">{remoteWorkspace.profiles.length} hồ sơ</strong>
        : {remoteWorkspace.profiles.map((p) => p.name).join(', ')}. Thao tác khôi phục sẽ
        thay thế toàn bộ danh sách hồ sơ hiện tại trên trình duyệt.
      </p>
      <div className="row-wrap">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={onImportWorkspace}
        >
          Khôi phục toàn bộ Workspace
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
          Hủy
        </button>
      </div>
    </div>
  );
}

type R2ObjectRowProps = {
  item: R2ObjectInfo;
  activeProfileName: string;
  isBusy: boolean;
  pendingAction: 'overwrite' | 'delete' | null;
  onLoad: (key: string) => void;
  onTogglePending: (action: 'overwrite' | 'delete') => void;
  onCancelPending: () => void;
  onConfirmOverwrite: (key: string, scope: SaveScope) => void;
  onConfirmDelete: (key: string) => void;
};

function R2ObjectRow({
  item,
  activeProfileName,
  isBusy,
  pendingAction,
  onLoad,
  onTogglePending,
  onCancelPending,
  onConfirmOverwrite,
  onConfirmDelete,
}: R2ObjectRowProps) {
  const badge = getKindBadge(item.kind);
  const singleOverwritePrompt =
    item.kind === 'profile'
      ? `Ghi đè '${item.key}' bằng hồ sơ '${activeProfileName}'?`
      : item.kind === 'workspace'
        ? `Ghi đè '${item.key}' bằng toàn bộ Workspace?`
        : null;

  return (
    <li className="r2-object-item" aria-label={item.key}>
      <div className="r2-object-main">
        <div className="r2-object-info">
          <span className="r2-object-key">{item.key}</span>
          <div className="r2-object-meta">
            <span className={badge.className}>{badge.label}</span>
            <span className="num">{formatByteSize(item.size)}</span>
            <span>·</span>
            <span className="num">{formatUploadedDate(item.uploaded)}</span>
          </div>
        </div>

        <div className="row-wrap">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={isBusy}
            onClick={() => onLoad(item.key)}
          >
            <Download size={14} aria-hidden="true" />
            <span>Tải về</span>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={isBusy}
            onClick={() => onTogglePending('overwrite')}
          >
            <Upload size={14} aria-hidden="true" />
            <span>Ghi đè</span>
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={isBusy}
            onClick={() => onTogglePending('delete')}
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>Xóa</span>
          </button>
        </div>
      </div>

      {pendingAction === 'overwrite' && (
        <div className="alert alert-warning r2-inline-confirm">
          {singleOverwritePrompt && item.kind !== null ? (
            <>
              <span>{singleOverwritePrompt}</span>
              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={isBusy}
                  onClick={() => onConfirmOverwrite(item.key, item.kind as SaveScope)}
                >
                  Xác nhận ghi đè
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={isBusy}
                  onClick={onCancelPending}
                >
                  Hủy
                </button>
              </div>
            </>
          ) : (
            <>
              <span>{`Chọn nội dung để ghi đè lên '${item.key}':`}</span>
              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={isBusy}
                  onClick={() => onConfirmOverwrite(item.key, 'profile')}
                >
                  Ghi đè bằng hồ sơ hiện tại
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={isBusy}
                  onClick={() => onConfirmOverwrite(item.key, 'workspace')}
                >
                  Ghi đè bằng toàn bộ Workspace
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={isBusy}
                  onClick={onCancelPending}
                >
                  Hủy
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {pendingAction === 'delete' && (
        <div className="alert alert-danger r2-inline-confirm">
          <span>{`Bạn có chắc chắn muốn xóa '${item.key}' khỏi R2?`}</span>
          <div className="row-wrap">
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={isBusy}
              onClick={() => onConfirmDelete(item.key)}
            >
              Xác nhận xóa
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={isBusy}
              onClick={onCancelPending}
            >
              Hủy
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Dialog for backing up, listing, restoring, overwriting, and deleting GPA JSON files on Cloudflare R2.
 */
export function R2Modal({ isOpen, onClose, config, client }: R2ModalProps) {
  const { workspace, activeProfile, actions, r2Sync } = useWorkspaceStore();
  const resolvedConfig = config ?? R2_CONFIG;
  const { workerUrl, syncToken } = resolvedConfig;

  const resolvedClient = useMemo<R2Client | null>(() => {
    if (client) {
      return client;
    }
    const nextConfig: R2Config = { workerUrl, syncToken };
    if (!isR2Configured(nextConfig)) {
      return null;
    }
    return createR2Client(nextConfig);
  }, [client, workerUrl, syncToken]);

  const [objects, setObjects] = useState<R2ObjectInfo[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const mappedProfileKey = hasOwnKey(r2Sync.keyByProfileId, activeProfile.id)
    ? r2Sync.keyByProfileId[activeProfile.id]
    : undefined;
  const defaultProfileKey =
    mappedProfileKey || `profiles/${slugifyProfileName(activeProfile.name)}.json`;

  const [profileKey, setProfileKey] = useState(defaultProfileKey);
  const [workspaceKey, setWorkspaceKey] = useState('workspace-backup.json');
  const [pendingSaveConfirm, setPendingSaveConfirm] =
    useState<PendingSaveConfirm | null>(null);
  const [pendingRowAction, setPendingRowAction] =
    useState<PendingRowAction | null>(null);
  const [loadedPayload, setLoadedPayload] = useState<R2LoadedPayload | null>(null);

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const listSeqRef = useRef(0);
  const mutationSeqRef = useRef(0);
  const hasEditedProfileKeyRef = useRef(false);
  const prevIsOpenRef = useRef(isOpen);
  const prevActiveProfileIdRef = useRef(activeProfile.id);
  const notifyManualLoadRef = useRef(r2Sync.notifyManualLoad);
  notifyManualLoadRef.current = r2Sync.notifyManualLoad;

  const registerKnownRemoteKeys = useCallback((items: R2ObjectInfo[]) => {
    for (const item of items) {
      notifyManualLoadRef.current(item.key, '', 'new');
    }
  }, []);

  const refreshObjectList = useCallback(
    async (targetClient: R2Client) => {
      const seq = ++listSeqRef.current;
      setIsLoadingList(true);
      setErrorMessage(null);

      try {
        const items = await targetClient.listObjects();
        if (!isOpenRef.current || seq !== listSeqRef.current) {
          return;
        }
        registerKnownRemoteKeys(items);
        setObjects(items);
      } catch (error) {
        if (!isOpenRef.current || seq !== listSeqRef.current) {
          return;
        }
        setErrorMessage(extractErrorMessage(error));
      } finally {
        if (isOpenRef.current && seq === listSeqRef.current) {
          setIsLoadingList(false);
        }
      }
    },
    [registerKnownRemoteKeys],
  );

  useEffect(() => {
    if (!isOpen) {
      listSeqRef.current += 1;
      mutationSeqRef.current += 1;
      setIsLoadingList(false);
      setIsMutating(false);
      return;
    }
    setWorkspaceKey('workspace-backup.json');
    setPendingSaveConfirm(null);
    setPendingRowAction(null);
    setLoadedPayload(null);
    setStatusMessage(null);
    setErrorMessage(null);
  }, [isOpen]);

  useEffect(() => {
    const justOpened = isOpen && !prevIsOpenRef.current;
    const profileChanged = activeProfile.id !== prevActiveProfileIdRef.current;
    prevIsOpenRef.current = isOpen;
    prevActiveProfileIdRef.current = activeProfile.id;

    if (!isOpen) {
      hasEditedProfileKeyRef.current = false;
      return;
    }

    if (justOpened || profileChanged) {
      hasEditedProfileKeyRef.current = false;
    }

    if (!hasEditedProfileKeyRef.current) {
      setProfileKey(defaultProfileKey);
    }
  }, [isOpen, activeProfile.id, defaultProfileKey]);

  useEffect(() => {
    if (!isOpen || !resolvedClient) {
      return;
    }
    void refreshObjectList(resolvedClient);
  }, [isOpen, resolvedClient, refreshObjectList]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const executeSave = async (targetKey: string, scope: SaveScope) => {
    if (!resolvedClient) {
      return;
    }
    const savedProfileId = activeProfile.id;
    const savedProfileName = activeProfile.name;
    const jsonText =
      scope === 'profile'
        ? exportProfileJson(activeProfile)
        : exportWorkspaceJson(workspace);

    const seq = ++mutationSeqRef.current;
    setIsMutating(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setPendingSaveConfirm(null);
    setPendingRowAction(null);

    try {
      await resolvedClient.saveJsonToR2(targetKey, jsonText);
      if (!isOpenRef.current || seq !== mutationSeqRef.current) {
        return;
      }
      if (scope === 'profile') {
        r2Sync.notifyManualSave(savedProfileId, targetKey);
      }
      setLoadedPayload((prev) => (prev?.key === targetKey ? null : prev));

      try {
        const updatedItems = await resolvedClient.listObjects();
        if (!isOpenRef.current || seq !== mutationSeqRef.current) {
          return;
        }
        registerKnownRemoteKeys(updatedItems);
        setObjects(updatedItems);
        setStatusMessage(
          scope === 'profile'
            ? `Đã lưu hồ sơ "${savedProfileName}" lên R2 (${targetKey}).`
            : `Đã lưu toàn bộ Workspace lên R2 (${targetKey}).`,
        );
      } catch (refreshError) {
        if (!isOpenRef.current || seq !== mutationSeqRef.current) {
          return;
        }
        setErrorMessage(
          `Đã lưu tệp lên R2, nhưng không làm mới được danh sách: ${extractErrorMessage(refreshError)}`,
        );
      }
    } catch (error) {
      if (isOpenRef.current && seq === mutationSeqRef.current) {
        setErrorMessage(extractErrorMessage(error));
      }
    } finally {
      if (isOpenRef.current && seq === mutationSeqRef.current) {
        setIsMutating(false);
      }
    }
  };

  const handleSaveRequest = (scope: SaveScope) => {
    const targetKey = (scope === 'profile' ? profileKey : workspaceKey).trim();
    if (!targetKey) {
      setErrorMessage('Tên tệp trên R2 không được để trống.');
      setStatusMessage(null);
      setPendingSaveConfirm(null);
      setPendingRowAction(null);
      return;
    }
    if (!R2_SAFE_KEY_REGEX.test(targetKey)) {
      setErrorMessage(
        "Tên tệp R2 chỉ dùng chữ không dấu, số, dấu '.', '-', '_', '/' (không chứa '..') và phải kết thúc bằng .json.",
      );
      setStatusMessage(null);
      setPendingSaveConfirm(null);
      setPendingRowAction(null);
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setPendingRowAction(null);

    const exists = objects.some((item) => item.key === targetKey);
    if (exists) {
      setPendingSaveConfirm({ scope, key: targetKey });
      return;
    }

    void executeSave(targetKey, scope);
  };

  const handleLoadObject = async (key: string) => {
    if (!resolvedClient) {
      return;
    }
    const seq = ++mutationSeqRef.current;
    setIsMutating(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setPendingSaveConfirm(null);
    setPendingRowAction(null);

    try {
      const loaded = await resolvedClient.loadJsonFromR2(key);
      if (!isOpenRef.current || seq !== mutationSeqRef.current) {
        return;
      }
      notifyManualLoadRef.current(loaded.key, '', 'new');
      setLoadedPayload(loaded);
    } catch (error) {
      if (isOpenRef.current && seq === mutationSeqRef.current) {
        setErrorMessage(extractErrorMessage(error));
      }
    } finally {
      if (isOpenRef.current && seq === mutationSeqRef.current) {
        setIsMutating(false);
      }
    }
  };

  const executeDelete = async (key: string) => {
    if (!resolvedClient) {
      return;
    }
    const seq = ++mutationSeqRef.current;
    setIsMutating(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setPendingRowAction(null);

    try {
      await resolvedClient.deleteObjectFromR2(key);
      if (!isOpenRef.current || seq !== mutationSeqRef.current) {
        return;
      }
      r2Sync.notifyManualDelete(key);
      setLoadedPayload((prev) => (prev?.key === key ? null : prev));

      try {
        const updatedItems = await resolvedClient.listObjects();
        if (!isOpenRef.current || seq !== mutationSeqRef.current) {
          return;
        }
        registerKnownRemoteKeys(updatedItems);
        setObjects(updatedItems);
        setStatusMessage(`Đã xóa tệp "${key}" khỏi Cloudflare R2.`);
      } catch (refreshError) {
        if (!isOpenRef.current || seq !== mutationSeqRef.current) {
          return;
        }
        setObjects((prev) => prev.filter((item) => item.key !== key));
        setErrorMessage(
          `Đã xóa tệp "${key}" khỏi R2, nhưng không làm mới được danh sách: ${extractErrorMessage(refreshError)}`,
        );
      }
    } catch (error) {
      if (isOpenRef.current && seq === mutationSeqRef.current) {
        setErrorMessage(extractErrorMessage(error));
      }
    } finally {
      if (isOpenRef.current && seq === mutationSeqRef.current) {
        setIsMutating(false);
      }
    }
  };

  const handleImportLoaded = (mode: 'new' | 'overwrite') => {
    if (!loadedPayload || loadedPayload.result.kind !== 'profile') {
      return;
    }
    const nextLoadedProfile = loadedPayload.result.profile;
    if (mode === 'new') {
      registerKnownRemoteKeys(objects);
      r2Sync.notifyManualLoad(loadedPayload.key, nextLoadedProfile.id, 'new');
      actions.importProfile(nextLoadedProfile, 'new');
    } else {
      actions.importProfile(nextLoadedProfile, 'overwrite');
      r2Sync.notifyManualLoad(loadedPayload.key, nextLoadedProfile.id, 'overwrite');
    }
    onClose();
  };

  const loadedProfile =
    loadedPayload?.result.kind === 'profile' ? loadedPayload.result.profile : null;
  const matchedProfileForOverwrite = loadedProfile
    ? workspace.profiles.find((p) => p.id === loadedProfile.id)
    : undefined;

  const isBusy = isLoadingList || isMutating;

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="r2-modal-title"
      >
        <div className="modal-header">
          <div>
            <h2
              id="r2-modal-title"
              className="modal-title"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}
            >
              <Cloud size={18} aria-hidden="true" />
              <span>Đồng bộ Cloudflare R2</span>
            </h2>
            <p className="muted-text">
              Lưu trữ và đồng bộ dữ liệu GPA riêng tư trên Bucket R2 của bạn
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="Đóng hộp thoại Cloudflare R2"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body">
          {!resolvedClient ? (
            <UnconfiguredNotice />
          ) : (
            <>
              {errorMessage && (
                <div className="alert alert-danger" role="alert">
                  {errorMessage}
                </div>
              )}

              {statusMessage && (
                <div className="alert alert-success" role="status">
                  {statusMessage}
                </div>
              )}

              <section className="section-box" aria-labelledby="r2-save-heading">
                <h3 id="r2-save-heading" className="section-heading">
                  Lưu lên R2
                </h3>
                <p className="muted-text">
                  Hồ sơ đang mở: <strong>{activeProfile.name}</strong> · Tổng số hồ sơ:{' '}
                  <span className="num">{workspace.profiles.length}</span>
                </p>

                <div className="r2-save-grid">
                  <div>
                    <label htmlFor="r2-profile-key" className="field-label">
                      Tên tệp hồ sơ trên R2
                    </label>
                    <div className="r2-save-row">
                      <input
                        id="r2-profile-key"
                        type="text"
                        className="input"
                        aria-label="Tên tệp hồ sơ trên R2"
                        value={profileKey}
                        disabled={isBusy}
                        onChange={(e) => {
                          hasEditedProfileKeyRef.current = true;
                          setProfileKey(e.target.value);
                          setPendingSaveConfirm(null);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={isBusy}
                        onClick={() => handleSaveRequest('profile')}
                      >
                        <Upload size={14} aria-hidden="true" />
                        <span>Lưu hồ sơ lên R2</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="r2-workspace-key" className="field-label">
                      Tên tệp toàn bộ Workspace trên R2
                    </label>
                    <div className="r2-save-row">
                      <input
                        id="r2-workspace-key"
                        type="text"
                        className="input"
                        value={workspaceKey}
                        disabled={isBusy}
                        onChange={(e) => {
                          setWorkspaceKey(e.target.value);
                          setPendingSaveConfirm(null);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={() => handleSaveRequest('workspace')}
                      >
                        <Upload size={14} aria-hidden="true" />
                        <span>Lưu toàn bộ lên R2</span>
                      </button>
                    </div>
                  </div>
                </div>

                {pendingSaveConfirm && (
                  <div className="alert alert-warning r2-inline-confirm">
                    <span>
                      Tệp đã tồn tại trên R2 — Xác nhận ghi đè? (
                      <code className="r2-code">{pendingSaveConfirm.key}</code>)
                    </span>
                    <div className="row-wrap">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={isBusy}
                        onClick={() =>
                          void executeSave(
                            pendingSaveConfirm.key,
                            pendingSaveConfirm.scope,
                          )
                        }
                      >
                        Xác nhận ghi đè
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={isBusy}
                        onClick={() => setPendingSaveConfirm(null)}
                      >
                        Hủy
                      </button>
                    </div>
                  </div>
                )}
              </section>

              <section className="section-box" aria-labelledby="r2-list-heading">
                <div className="r2-section-header">
                  <h3 id="r2-list-heading" className="section-heading">
                    Dữ liệu trên Bucket R2
                  </h3>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isBusy}
                    onClick={() => void refreshObjectList(resolvedClient)}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>{isLoadingList ? 'Đang tải...' : 'Làm mới'}</span>
                  </button>
                </div>

                {loadedPayload && (
                  <LoadedPayloadPreview
                    payload={loadedPayload}
                    activeProfile={activeProfile}
                    matchedProfile={matchedProfileForOverwrite}
                    onImportProfile={handleImportLoaded}
                    onImportWorkspace={() => {
                      if (loadedPayload.result.kind !== 'workspace') return;
                      registerKnownRemoteKeys(objects);
                      actions.importWorkspace(loadedPayload.result.workspace);
                      onClose();
                    }}
                    onCancel={() => setLoadedPayload(null)}
                  />
                )}

                {isLoadingList && objects.length === 0 ? (
                  <p className="muted-text">Đang tải danh sách tệp từ Cloudflare R2...</p>
                ) : objects.length === 0 ? (
                  <p className="muted-text">
                    Chưa có tệp dữ liệu nào trên Bucket R2.
                  </p>
                ) : (
                  <ul
                    className="r2-object-list"
                    aria-label="Danh sách tệp trên R2"
                  >
                    {objects.map((item) => {
                      const activeRowAction =
                        pendingRowAction?.key === item.key
                          ? pendingRowAction.action
                          : null;

                      return (
                        <R2ObjectRow
                          key={item.key}
                          item={item}
                          activeProfileName={activeProfile.name}
                          isBusy={isBusy}
                          pendingAction={activeRowAction}
                          onLoad={(key) => void handleLoadObject(key)}
                          onTogglePending={(action) => {
                            setPendingSaveConfirm(null);
                            setPendingRowAction(
                              activeRowAction === action
                                ? null
                                : { key: item.key, action },
                            );
                          }}
                          onCancelPending={() => setPendingRowAction(null)}
                          onConfirmOverwrite={(key, scope) =>
                            void executeSave(key, scope)
                          }
                          onConfirmDelete={(key) => void executeDelete(key)}
                        />
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
