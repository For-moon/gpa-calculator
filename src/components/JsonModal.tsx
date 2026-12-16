import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileUp,
  FolderInput,
  X,
} from 'lucide-react';
import {
  exportProfileJson,
  exportWorkspaceJson,
  type ImportValidationResult,
  validateImportedPayload,
} from '../engine/validation';
import { useWorkspaceStore } from '../state/useWorkspaceStore';
import { slugifyProfileName } from './slugify';

export type JsonModalProps = {
  isOpen: boolean;
  onClose: () => void;
};

function getTodayDateStamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function downloadJsonFile(filename: string, content: string): void {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Không thể đọc tệp đã chọn.'));
    reader.readAsText(file);
  });
}

/**
 * Dialog for exporting profile/workspace JSON snapshots and validating/importing JSON payloads.
 */
export function JsonModal({ isOpen, onClose }: JsonModalProps) {
  const { workspace, activeProfile, actions } = useWorkspaceStore();
  const [rawJson, setRawJson] = useState('');
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [validationResult, setValidationResult] =
    useState<ImportValidationResult | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setRawJson('');
    setSelectedFileName(null);
    setValidationResult(null);
    setCopyFeedback(null);
  }, [isOpen]);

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

  const today = getTodayDateStamp();
  const profileFilename = `gpa-profile-${slugifyProfileName(activeProfile.name)}-${today}.json`;
  const workspaceFilename = `gpa-workspace-${today}.json`;

  const handleCopy = async (label: string, jsonText: string) => {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        setCopyFeedback('Trình duyệt không hỗ trợ sao chép tự động. Vui lòng tải tệp JSON.');
        return;
      }
      await navigator.clipboard.writeText(jsonText);
      setCopyFeedback(`Đã sao chép ${label} vào bộ nhớ tạm.`);
    } catch {
      setCopyFeedback('Không thể sao chép vào bộ nhớ tạm. Vui lòng tải tệp JSON.');
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    try {
      const content = await readFileAsText(file);
      setSelectedFileName(file.name);
      setRawJson(content);
      setValidationResult(validateImportedPayload(content));
    } catch {
      setValidationResult({
        ok: false,
        errors: ['Không thể đọc nội dung tệp JSON đã chọn.'],
      });
    } finally {
      input.value = '';
    }
  };

  const handleValidateClick = () => {
    setValidationResult(validateImportedPayload(rawJson));
  };

  const handleImportProfile = (mode: 'new' | 'overwrite') => {
    if (!validationResult || !validationResult.ok || validationResult.kind !== 'profile') {
      return;
    }
    actions.importProfile(validationResult.profile, mode);
    onClose();
  };

  const handleImportWorkspace = () => {
    if (!validationResult || !validationResult.ok || validationResult.kind !== 'workspace') {
      return;
    }
    actions.importWorkspace(validationResult.workspace);
    onClose();
  };

  const matchedProfileForOverwrite =
    validationResult && validationResult.ok && validationResult.kind === 'profile'
      ? workspace.profiles.find((p) => p.id === validationResult.profile.id)
      : undefined;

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
        aria-labelledby="json-modal-title"
      >
        <div className="modal-header">
          <div>
            <h2 id="json-modal-title" className="modal-title">
              Xuất &amp; Nhập dữ liệu JSON
            </h2>
            <p className="muted-text">
              Sao lưu hoặc khôi phục hồ sơ và toàn bộ dữ liệu trên trình duyệt
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="Đóng hộp thoại JSON"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="modal-body">
          <section className="section-box" aria-labelledby="json-export-heading">
            <h3 id="json-export-heading" className="section-heading">
              Xuất dữ liệu sao lưu
            </h3>
            <p className="muted-text">
              Hồ sơ hiện tại: <strong>{activeProfile.name}</strong> · Tổng số hồ sơ:{' '}
              <span className="num">{workspace.profiles.length}</span>
            </p>

            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() =>
                  downloadJsonFile(profileFilename, exportProfileJson(activeProfile))
                }
              >
                <Download size={14} aria-hidden="true" />
                <span>Tải JSON hồ sơ hiện tại</span>
              </button>

              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void handleCopy('JSON hồ sơ', exportProfileJson(activeProfile))
                }
              >
                <Copy size={14} aria-hidden="true" />
                <span>Sao chép JSON hồ sơ</span>
              </button>

              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  downloadJsonFile(workspaceFilename, exportWorkspaceJson(workspace))
                }
              >
                <Download size={14} aria-hidden="true" />
                <span>Tải JSON toàn bộ dữ liệu</span>
              </button>

              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void handleCopy('JSON toàn bộ dữ liệu', exportWorkspaceJson(workspace))
                }
              >
                <Copy size={14} aria-hidden="true" />
                <span>Sao chép JSON toàn bộ</span>
              </button>
            </div>

            {copyFeedback && (
              <div className="alert alert-info" role="status">
                {copyFeedback}
              </div>
            )}
          </section>

          <section className="section-box" aria-labelledby="json-import-heading">
            <h3 id="json-import-heading" className="section-heading">
              Nhập dữ liệu từ tệp hoặc văn bản JSON
            </h3>

            <div>
              <label htmlFor="json-file-input" className="field-label">
                Chọn tệp JSON (.json)
              </label>
              <div className="row-wrap">
                <input
                  id="json-file-input"
                  type="file"
                  accept=".json,application/json"
                  aria-label="Chọn tệp JSON để nhập"
                  onChange={(e) => void handleFileChange(e)}
                />
                {selectedFileName && (
                  <span className="badge badge-accent">
                    <FileUp size={12} aria-hidden="true" />
                    <span>{selectedFileName}</span>
                  </span>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="json-textarea" className="field-label">
                Hoặc dán nội dung JSON vào đây
              </label>
              <textarea
                id="json-textarea"
                aria-label="Dán nội dung JSON"
                className="textarea"
                rows={6}
                placeholder='{"schemaVersion": 1, "kind": "profile", ...}'
                value={rawJson}
                onChange={(e) => {
                  setRawJson(e.target.value);
                  if (validationResult !== null) {
                    setValidationResult(null);
                  }
                }}
              />
            </div>

            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleValidateClick}
              >
                <FolderInput size={14} aria-hidden="true" />
                <span>Kiểm tra JSON</span>
              </button>
            </div>

            {validationResult && !validationResult.ok && (
              <div className="alert alert-danger" role="alert">
                <strong>Dữ liệu JSON không hợp lệ:</strong>
                <ul className="alert-list">
                  {validationResult.errors.map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            {validationResult &&
              validationResult.ok &&
              validationResult.kind === 'profile' && (
                <div className="alert alert-success">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Check size={16} aria-hidden="true" />
                    <strong>Hồ sơ hợp lệ sẵn sàng nhập</strong>
                  </div>
                  <p style={{ margin: '0.4rem 0' }}>
                    Tên hồ sơ: <strong>{validationResult.profile.name}</strong> ·{' '}
                    <span className="num">
                      {validationResult.profile.semesters.length} học kỳ
                    </span>{' '}
                    ·{' '}
                    <span className="num">
                      {validationResult.profile.semesters.reduce(
                        (sum, s) => sum + s.courses.length,
                        0,
                      )}{' '}
                      môn học
                    </span>
                  </p>
                  <p className="muted-text" style={{ marginBottom: '0.6rem' }}>
                    {matchedProfileForOverwrite
                      ? `Tìm thấy hồ sơ trùng mã "${matchedProfileForOverwrite.name}". Bạn có thể ghi đè hoặc thêm thành hồ sơ mới.`
                      : `Chọn "Ghi đè hồ sơ hiện tại" để thay thế hồ sơ đang mở (${activeProfile.name}), hoặc thêm thành hồ sơ mới.`}
                  </p>
                  <div className="row-wrap">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => handleImportProfile('new')}
                    >
                      Thêm thành hồ sơ mới
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => handleImportProfile('overwrite')}
                    >
                      {matchedProfileForOverwrite
                        ? 'Ghi đè hồ sơ trùng'
                        : 'Ghi đè hồ sơ hiện tại'}
                    </button>
                  </div>
                </div>
              )}

            {validationResult &&
              validationResult.ok &&
              validationResult.kind === 'workspace' && (
                <div className="alert alert-warning">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Check size={16} aria-hidden="true" />
                    <strong>Gói dữ liệu toàn bộ (Workspace) hợp lệ</strong>
                  </div>
                  <p style={{ margin: '0.4rem 0' }}>
                    Bao gồm{' '}
                    <strong className="num">
                      {validationResult.workspace.profiles.length} hồ sơ
                    </strong>
                    :{' '}
                    {validationResult.workspace.profiles
                      .map((p) => p.name)
                      .join(', ')}
                    . Thao tác này sẽ thay thế toàn bộ danh sách hồ sơ hiện tại.
                  </p>
                  <div className="row-wrap">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={handleImportWorkspace}
                    >
                      Nhập toàn bộ dữ liệu
                    </button>
                  </div>
                </div>
              )}
          </section>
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
