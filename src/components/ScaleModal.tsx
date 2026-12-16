import React, { useEffect, useRef, useState } from 'react';
import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import {
  cloneGradingScale,
  DEFAULT_SCALE_VN_A_PLUS,
  DEFAULT_SCALE_VN_STANDARD,
} from '../engine/presets';
import { normalizeFloat } from '../engine/rounding';
import type { GradeScaleTier } from '../engine/types';
import { validateGradingScale } from '../engine/validation';
import { useWorkspaceStore } from '../state/useWorkspaceStore';

export type ScaleModalProps = {
  isOpen: boolean;
  onClose: () => void;
};

type DraftTierRow = {
  id: string;
  minScore10Text: string;
  letter: string;
  gpa4Text: string;
};

function toDraftRows(scale: GradeScaleTier[]): DraftTierRow[] {
  return cloneGradingScale(scale)
    .sort((a, b) => b.minScore10 - a.minScore10)
    .map((tier) => ({
      id: tier.id,
      minScore10Text: String(tier.minScore10),
      letter: tier.letter,
      gpa4Text: String(tier.gpa4),
    }));
}

function parseDraftNumber(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return Number.NaN;
  }
  return Number(trimmed);
}

function parseDraftRow(row: DraftTierRow): GradeScaleTier {
  return {
    id: row.id,
    minScore10: parseDraftNumber(row.minScore10Text),
    letter: row.letter,
    gpa4: parseDraftNumber(row.gpa4Text),
  };
}

function formatScore(value: number): string {
  const norm = normalizeFloat(value);
  return Number.isInteger(norm * 10) ? norm.toFixed(1) : String(norm);
}

function computeRangeLabel(rowIndex: number, rows: DraftTierRow[]): string {
  const minVal = parseDraftNumber(rows[rowIndex].minScore10Text);
  if (!Number.isFinite(minVal) || minVal < 0 || minVal > 10) {
    return '—';
  }
  const normalizedMin = normalizeFloat(minVal);

  const validMins: number[] = [];
  let duplicateCount = 0;
  for (const row of rows) {
    const val = parseDraftNumber(row.minScore10Text);
    if (Number.isFinite(val) && val >= 0 && val <= 10) {
      const norm = normalizeFloat(val);
      validMins.push(norm);
      if (Math.abs(norm - normalizedMin) < 1e-9) {
        duplicateCount += 1;
      }
    }
  }

  if (duplicateCount > 1) {
    return 'Trùng ngưỡng';
  }

  const higherMins = validMins
    .filter((val) => val > normalizedMin + 1e-9)
    .sort((a, b) => a - b);

  if (higherMins.length === 0) {
    return `${formatScore(normalizedMin)} – 10.0`;
  }

  return `${formatScore(normalizedMin)} – < ${formatScore(higherMins[0])}`;
}

/**
 * Dialog for viewing, editing, preset-switching, and validating the active profile's 10-to-4 grading scale.
 */
export function ScaleModal({ isOpen, onClose }: ScaleModalProps) {
  const { activeProfile, actions } = useWorkspaceStore();
  const [rows, setRows] = useState<DraftTierRow[]>(() =>
    toDraftRows(activeProfile.gradingScale),
  );
  const [errors, setErrors] = useState<string[]>([]);
  const tierCounterRef = useRef(0);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setRows(toDraftRows(activeProfile.gradingScale));
    setErrors([]);
  }, [isOpen, activeProfile.id, activeProfile.gradingScale]);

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

  const updateRow = (id: string, patch: Partial<DraftTierRow>) => {
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
    if (errors.length > 0) {
      setErrors([]);
    }
  };

  const addRow = () => {
    tierCounterRef.current += 1;
    const newId = `tier-custom-${Date.now().toString(36)}-${tierCounterRef.current}`;
    setRows((prev) => [
      ...prev,
      {
        id: newId,
        minScore10Text: '',
        letter: '',
        gpa4Text: '',
      },
    ]);
    if (errors.length > 0) {
      setErrors([]);
    }
  };

  const removeRow = (id: string) => {
    setRows((prev) => prev.filter((row) => row.id !== id));
    if (errors.length > 0) {
      setErrors([]);
    }
  };

  const applyPreset = (preset: GradeScaleTier[]) => {
    setRows(toDraftRows(preset));
    setErrors([]);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidateTiers = rows.map(parseDraftRow);
    const result = validateGradingScale(candidateTiers);
    if (!result.valid) {
      setErrors(result.errors);
      return;
    }

    actions.updateGradingScale(candidateTiers);
    onClose();
  };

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
        aria-labelledby="scale-modal-title"
      >
        <div className="modal-header">
          <div>
            <h2 id="scale-modal-title" className="modal-title">
              Cấu hình thang điểm quy đổi (Hệ 10 → 4)
            </h2>
            <p className="muted-text">
              Hồ sơ: <strong>{activeProfile.name}</strong>
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label="Đóng hộp thoại thang điểm"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form noValidate onSubmit={handleSubmit}>
          <div className="modal-body">
            <div className="row-wrap">
              <span className="muted-text">Mẫu nhanh:</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => applyPreset(DEFAULT_SCALE_VN_STANDARD)}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Thang chuẩn VN (A → F)</span>
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => applyPreset(DEFAULT_SCALE_VN_A_PLUS)}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Thang có A+ (A+ → F)</span>
              </button>
            </div>

            {errors.length > 0 && (
              <div className="alert alert-danger" role="alert">
                <strong>Thang điểm chưa hợp lệ:</strong>
                <ul className="alert-list">
                  {errors.map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Từ điểm (hệ 10)</th>
                    <th>Khoảng điểm</th>
                    <th>Điểm chữ</th>
                    <th>GPA hệ 4</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={row.id}>
                      <td>
                        <input
                          type="number"
                          step="any"
                          min={0}
                          max={10}
                          className="input num"
                          aria-label={`Ngưỡng điểm hệ 10 mức ${index + 1}`}
                          value={row.minScore10Text}
                          onChange={(e) =>
                            updateRow(row.id, { minScore10Text: e.target.value })
                          }
                        />
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        <span className="badge">
                          {computeRangeLabel(index, rows)}
                        </span>
                      </td>
                      <td>
                        <input
                          type="text"
                          className="input"
                          aria-label={`Điểm chữ mức ${index + 1}`}
                          value={row.letter}
                          onChange={(e) =>
                            updateRow(row.id, { letter: e.target.value })
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          step="any"
                          min={0}
                          className="input num"
                          aria-label={`GPA hệ 4 mức ${index + 1}`}
                          value={row.gpa4Text}
                          onChange={(e) =>
                            updateRow(row.id, { gpa4Text: e.target.value })
                          }
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          aria-label={`Xóa mức điểm ${row.letter.trim() || `#${index + 1}`}`}
                          onClick={() => removeRow(row.id)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          <span>Xóa</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="row-wrap">
              <button type="button" className="btn btn-sm" onClick={addRow}>
                <Plus size={14} aria-hidden="true" />
                <span>Thêm mức điểm</span>
              </button>
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Hủy
            </button>
            <button type="submit" className="btn btn-primary">
              Lưu thang điểm
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
