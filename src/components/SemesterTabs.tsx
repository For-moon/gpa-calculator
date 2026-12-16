import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { computeCumulativeGpa, computeSemesterGpa } from '../engine/calculator';
import type { GpaSummary } from '../engine/types';
import { useWorkspaceStore } from '../state/useWorkspaceStore';
import '../styles/courses.css';

type TabInlineMode = 'none' | 'add' | 'rename' | 'confirm-delete';

function formatGpa(value: number | null): string {
  return value === null ? '--' : value.toFixed(2);
}

function shouldShowProjectedPill(official: GpaSummary, projected: GpaSummary): boolean {
  if (projected.gpa4 === null) {
    return false;
  }
  if (official.gpa4 === null) {
    return true;
  }
  return (
    Math.abs(projected.gpa4 - official.gpa4) > 1e-6 ||
    projected.countedCredits !== official.countedCredits
  );
}

/**
 * Renders the "All semesters" and per-semester tab strip with GPA pills,
 * semester creation, and active semester rename/reorder/delete controls.
 */
export function SemesterTabs() {
  const { activeProfile, activeSemesterId, setActiveSemesterId, actions } =
    useWorkspaceStore();

  const [inlineMode, setInlineMode] = useState<TabInlineMode>('none');
  const [nameInput, setNameInput] = useState('');
  const [inlineError, setInlineError] = useState<string | null>(null);

  const sortedSemesters = useMemo(
    () => [...activeProfile.semesters].sort((a, b) => a.order - b.order),
    [activeProfile.semesters],
  );

  const cumulativeSummary = useMemo(
    () =>
      computeCumulativeGpa(
        activeProfile.semesters,
        activeProfile.gradingScale,
        activeProfile.settings,
      ),
    [activeProfile.semesters, activeProfile.gradingScale, activeProfile.settings],
  );

  const semesterSummaries = useMemo(
    () =>
      new Map(
        sortedSemesters.map((semester) => [
          semester.id,
          computeSemesterGpa(
            semester,
            activeProfile.gradingScale,
            activeProfile.settings.roundingMode,
          ),
        ]),
      ),
    [
      sortedSemesters,
      activeProfile.gradingScale,
      activeProfile.settings.roundingMode,
    ],
  );

  const activeIndex = sortedSemesters.findIndex((s) => s.id === activeSemesterId);
  const activeSemester = activeIndex >= 0 ? sortedSemesters[activeIndex] : null;

  const closeInline = () => {
    setInlineMode('none');
    setNameInput('');
    setInlineError(null);
  };

  const openAddForm = () => {
    if (inlineMode === 'add') {
      closeInline();
      return;
    }
    setInlineMode('add');
    setNameInput('');
    setInlineError(null);
  };

  const openRenameForm = () => {
    if (!activeSemester) {
      return;
    }
    if (inlineMode === 'rename') {
      closeInline();
      return;
    }
    setInlineMode('rename');
    setNameInput(activeSemester.name);
    setInlineError(null);
  };

  const openDeleteConfirm = () => {
    if (!activeSemester) {
      return;
    }
    if (inlineMode === 'confirm-delete') {
      closeInline();
      return;
    }
    setInlineMode('confirm-delete');
    setInlineError(null);
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inlineMode === 'add') {
      actions.addSemester(nameInput);
      closeInline();
      return;
    }
    if (inlineMode === 'rename' && activeSemester) {
      const trimmed = nameInput.trim();
      if (!trimmed) {
        setInlineError('Tên học kỳ không được để trống.');
        return;
      }
      actions.renameSemester(activeSemester.id, trimmed);
      closeInline();
    }
  };

  const showAllProjected = shouldShowProjectedPill(
    cumulativeSummary.official,
    cumulativeSummary.projected,
  );

  return (
    <section className="card semester-tabs-card" aria-label="Điều hướng học kỳ">
      <div className="semester-tabs-top">
        <div className="semester-tablist" role="tablist" aria-label="Danh sách học kỳ">
          <button
            type="button"
            role="tab"
            aria-selected={activeSemesterId === 'all'}
            className={`semester-tab ${activeSemesterId === 'all' ? 'semester-tab--active' : ''}`}
            onClick={() => {
              closeInline();
              setActiveSemesterId('all');
            }}
          >
            <span>Tất cả kỳ</span>
            <span className="semester-tab-pills">
              <span
                className="semester-tab-pill num"
                title={`GPA chính thức: ${formatGpa(cumulativeSummary.official.gpa4)}`}
              >
                {formatGpa(cumulativeSummary.official.gpa4)}
              </span>
              {showAllProjected && (
                <span
                  className="semester-tab-pill semester-tab-pill--sim num"
                  title={`GPA giả lập: ${formatGpa(cumulativeSummary.projected.gpa4)}`}
                >
                  GL {formatGpa(cumulativeSummary.projected.gpa4)}
                </span>
              )}
            </span>
          </button>

          {sortedSemesters.map((semester) => {
            const summary = semesterSummaries.get(semester.id);
            const official = summary?.official ?? {
              gpa4: null,
              gpa10: null,
              countedCredits: 0,
              courseCount: 0,
            };
            const projected = summary?.projected ?? official;
            const showProjected = shouldShowProjectedPill(official, projected);
            const isSelected = activeSemesterId === semester.id;

            return (
              <button
                key={semester.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`semester-tab ${isSelected ? 'semester-tab--active' : ''}`}
                onClick={() => {
                  closeInline();
                  setActiveSemesterId(semester.id);
                }}
              >
                <span>{semester.name}</span>
                <span className="semester-tab-pills">
                  <span
                    className="semester-tab-pill num"
                    title={`GPA chính thức kỳ ${semester.name}: ${formatGpa(official.gpa4)}`}
                  >
                    {formatGpa(official.gpa4)}
                  </span>
                  {showProjected && (
                    <span
                      className="semester-tab-pill semester-tab-pill--sim num"
                      title={`GPA giả lập kỳ ${semester.name}: ${formatGpa(projected.gpa4)}`}
                    >
                      GL {formatGpa(projected.gpa4)}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>

        <button type="button" className="btn btn-sm" onClick={openAddForm}>
          <Plus size={14} aria-hidden="true" />
          <span>+ Thêm kỳ</span>
        </button>
      </div>

      {activeSemester && (
        <div className="semester-controls">
          <span className="semester-controls-title">
            Quản lý kỳ: <strong>{activeSemester.name}</strong>
          </span>
          <div className="semester-controls-actions">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={openRenameForm}
            >
              <Pencil size={13} aria-hidden="true" />
              <span>Đổi tên kỳ</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Di chuyển học kỳ lên trước"
              disabled={activeIndex <= 0}
              onClick={() => actions.moveSemester(activeSemester.id, 'up')}
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>Trước</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Di chuyển học kỳ xuống sau"
              disabled={activeIndex >= sortedSemesters.length - 1}
              onClick={() => actions.moveSemester(activeSemester.id, 'down')}
            >
              <span>Sau</span>
              <ArrowRight size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={openDeleteConfirm}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>Xóa kỳ</span>
            </button>
          </div>
        </div>
      )}

      {(inlineMode === 'add' || inlineMode === 'rename') && (
        <form
          className="semester-inline-form"
          noValidate
          onSubmit={handleFormSubmit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              closeInline();
            }
          }}
        >
          <label
            htmlFor="semester-name-input"
            className="field-label"
            style={{ marginBottom: 0 }}
          >
            {inlineMode === 'add' ? 'Tên học kỳ mới' : 'Tên học kỳ'}
          </label>
          <input
            id="semester-name-input"
            aria-label={inlineMode === 'add' ? 'Tên học kỳ mới' : 'Tên học kỳ'}
            type="text"
            className="input input-compact"
            placeholder={`Học kỳ ${sortedSemesters.length + 1}`}
            value={nameInput}
            onChange={(e) => {
              setNameInput(e.target.value);
              if (inlineError) setInlineError(null);
            }}
            autoFocus
          />
          <button type="submit" className="btn btn-sm btn-primary">
            {inlineMode === 'add' ? 'Thêm kỳ' : 'Lưu tên'}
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

      {inlineMode === 'confirm-delete' && activeSemester && (
        <div
          className="semester-inline-form"
          role="region"
          aria-label="Xác nhận xóa học kỳ"
        >
          <span className="muted-text">
            Xóa <strong>{activeSemester.name}</strong> cùng toàn bộ môn học bên trong?
          </span>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => {
              actions.deleteSemester(activeSemester.id);
              closeInline();
            }}
          >
            Xác nhận xóa kỳ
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
    </section>
  );
}
