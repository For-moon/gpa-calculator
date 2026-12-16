import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { evaluateCourse } from '../engine/calculator';
import { COMPONENT_TEMPLATES } from '../engine/presets';
import { normalizeFloat } from '../engine/rounding';
import { computeCourseReverseTargets } from '../engine/simulator';
import type { Course, CourseStatus, RoundingMode } from '../engine/types';
import { useWorkspaceStore } from '../state/useWorkspaceStore';
import { formatScaleMax } from './gpaDisplay';
import '../styles/courses.css';

export type OtherCourseOption = {
  semesterId: string;
  semesterName: string;
  course: Course;
};

export type CourseCardProps = {
  semesterId: string;
  course: Course;
  defaultExpanded?: boolean;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  otherCourses?: OtherCourseOption[];
  retakeStatus?: 'winner' | 'superseded' | null;
};

const STATUS_OPTIONS: Array<{ value: CourseStatus; label: string }> = [
  { value: 'completed', label: 'Đã học' },
  { value: 'in_progress', label: 'Đang học · Giả lập' },
  { value: 'excluded', label: 'Không tính GPA' },
];

function formatNumberClean(value: number): string {
  const norm = normalizeFloat(value);
  return String(norm);
}

function formatScore10(value: number, mode: RoundingMode): string {
  if (mode === '1_decimal') {
    return value.toFixed(1);
  }
  if (mode === '2_decimals') {
    return value.toFixed(2);
  }
  return formatNumberClean(value);
}

type DraftNumericInputProps = {
  id?: string;
  ariaLabel: string;
  value: number | null;
  allowEmptyNull?: boolean;
  min?: number;
  max?: number;
  step?: string;
  placeholder?: string;
  className?: string;
  onCommit: (next: number | null) => void;
};

function DraftNumericInput({
  id,
  ariaLabel,
  value,
  allowEmptyNull = false,
  min,
  max,
  step = 'any',
  placeholder,
  className = 'input',
  onCommit,
}: DraftNumericInputProps) {
  const [draft, setDraft] = useState<string>(() =>
    value === null ? '' : String(value),
  );
  const lastCommittedRef = useRef<number | null>(value);

  useEffect(() => {
    if (value !== lastCommittedRef.current) {
      lastCommittedRef.current = value;
      setDraft(value === null ? '' : String(value));
    }
  }, [value]);

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    setDraft(raw);

    if (raw.trim() === '') {
      if (event.target.validity?.badInput) {
        return;
      }
      if (allowEmptyNull) {
        lastCommittedRef.current = null;
        onCommit(null);
      } else {
        lastCommittedRef.current = 0;
        onCommit(0);
      }
      return;
    }

    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      return;
    }
    if (min !== undefined && parsed < min) {
      return;
    }
    if (max !== undefined && parsed > max) {
      return;
    }
    lastCommittedRef.current = parsed;
    onCommit(parsed);
  };

  const handleBlur = () => {
    if (draft.trim() === '') {
      setDraft(value === null ? '' : String(value));
      return;
    }
    const parsed = Number(draft);
    if (
      !Number.isFinite(parsed) ||
      (min !== undefined && parsed < min) ||
      (max !== undefined && parsed > max)
    ) {
      setDraft(value === null ? '' : String(value));
    }
  };

  return (
    <input
      id={id}
      type="number"
      aria-label={ariaLabel}
      className={className}
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      value={draft}
      onChange={handleChange}
      onBlur={handleBlur}
    />
  );
}

type DraftTextInputProps = {
  id?: string;
  ariaLabel?: string;
  value: string;
  className?: string;
  placeholder?: string;
  onCommit: (next: string) => void;
};

function DraftTextInput({
  id,
  ariaLabel,
  value,
  className = 'input',
  placeholder,
  onCommit,
}: DraftTextInputProps) {
  const [draft, setDraft] = useState<string>(value);
  const lastCommittedRef = useRef<string>(value);

  useEffect(() => {
    if (value !== lastCommittedRef.current) {
      lastCommittedRef.current = value;
      setDraft(value);
    }
  }, [value]);

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    setDraft(raw);
    const trimmed = raw.trim();
    if (trimmed.length > 0 && trimmed !== lastCommittedRef.current) {
      lastCommittedRef.current = trimmed;
      onCommit(trimmed);
    }
  };

  const handleBlur = () => {
    const trimmed = draft.trim();
    if (trimmed.length === 0) {
      setDraft(value);
      return;
    }
    if (trimmed !== lastCommittedRef.current) {
      lastCommittedRef.current = trimmed;
      onCommit(trimmed);
    }
    setDraft(trimmed);
  };

  return (
    <input
      id={id}
      type="text"
      aria-label={ariaLabel}
      className={className}
      placeholder={placeholder}
      value={draft}
      onChange={handleChange}
      onBlur={handleBlur}
    />
  );
}

/**
 * Collapsible course editor card displaying status pills, weight validation,
 * component score editing, preset pills, retake linking, and reverse-target predictions.
 */
export function CourseCard({
  semesterId,
  course,
  defaultExpanded = false,
  isExpanded,
  onToggleExpand,
  otherCourses,
  retakeStatus = null,
}: CourseCardProps) {
  const { activeProfile, actions } = useWorkspaceStore();
  const [internalExpanded, setInternalExpanded] = useState<boolean>(defaultExpanded);
  const expanded = isExpanded ?? internalExpanded;
  const handleToggleExpand = () => {
    if (onToggleExpand) {
      onToggleExpand();
    } else {
      setInternalExpanded((prev) => !prev);
    }
  };
  const panelId = useId();

  const evalResult = useMemo(
    () =>
      evaluateCourse(
        course,
        activeProfile.gradingScale,
        activeProfile.settings.roundingMode,
      ),
    [course, activeProfile.gradingScale, activeProfile.settings.roundingMode],
  );

  const rawWeightSum = useMemo(
    () =>
      normalizeFloat(
        course.components.reduce(
          (sum, comp) =>
            sum + (Number.isFinite(comp.weightPercent) ? comp.weightPercent : 0),
          0,
        ),
      ),
    [course.components],
  );

  const resolvedOtherCourses = useMemo<OtherCourseOption[]>(() => {
    if (otherCourses) {
      return otherCourses.filter((item) => item.course.id !== course.id);
    }
    const sortedSemesters = [...activeProfile.semesters].sort(
      (a, b) => a.order - b.order,
    );
    const list: OtherCourseOption[] = [];
    for (const sem of sortedSemesters) {
      for (const candidate of sem.courses) {
        if (candidate.id !== course.id) {
          list.push({
            semesterId: sem.id,
            semesterName: sem.name,
            course: candidate,
          });
        }
      }
    }
    return list;
  }, [otherCourses, activeProfile.semesters, course.id]);

  const reverseRows = useMemo(() => {
    if (evalResult.state !== 'incomplete') {
      return [];
    }
    return computeCourseReverseTargets(
      evalResult,
      activeProfile.gradingScale,
      activeProfile.settings.roundingMode,
    );
  }, [
    evalResult,
    activeProfile.gradingScale,
    activeProfile.settings.roundingMode,
  ]);

  const blankComponents = useMemo(
    () =>
      course.components.filter(
        (comp) => comp.score === null || !Number.isFinite(comp.score),
      ),
    [course.components],
  );

  const selectedRetakeTarget = useMemo(() => {
    const groupId = course.retakeGroupId?.trim();
    if (!groupId) {
      return '';
    }
    const match = resolvedOtherCourses.find(
      (item) => item.course.retakeGroupId?.trim() === groupId,
    );
    return match ? match.course.id : '__unlinked__';
  }, [course.retakeGroupId, resolvedOtherCourses]);

  const clearOrphanPartnerIfNeeded = (oldGroupId: string) => {
    if (!oldGroupId) {
      return;
    }
    const remainingPartners = resolvedOtherCourses.filter(
      (item) => item.course.retakeGroupId?.trim() === oldGroupId,
    );
    if (remainingPartners.length === 1) {
      const solePartner = remainingPartners[0];
      actions.updateCourse(solePartner.semesterId, solePartner.course.id, {
        retakeGroupId: undefined,
      });
    }
  };

  const handleRetakeChange = (targetCourseId: string) => {
    if (targetCourseId === '__unlinked__') {
      return;
    }
    const oldGroupId = course.retakeGroupId?.trim() ?? '';

    if (!targetCourseId) {
      clearOrphanPartnerIfNeeded(oldGroupId);
      actions.updateCourse(semesterId, course.id, { retakeGroupId: undefined });
      return;
    }

    const targetOption = resolvedOtherCourses.find(
      (item) => item.course.id === targetCourseId,
    );
    if (!targetOption) {
      return;
    }

    const existingTargetGroupId = targetOption.course.retakeGroupId?.trim() ?? '';
    const nextGroupId = existingTargetGroupId || `retake-${targetOption.course.id}`;

    if (oldGroupId && oldGroupId !== nextGroupId) {
      clearOrphanPartnerIfNeeded(oldGroupId);
    }

    if (!existingTargetGroupId) {
      actions.updateCourse(targetOption.semesterId, targetOption.course.id, {
        retakeGroupId: nextGroupId,
      });
    }
    if (oldGroupId !== nextGroupId) {
      actions.updateCourse(semesterId, course.id, { retakeGroupId: nextGroupId });
    }
  };

  const cardStateClass =
    evalResult.state === 'weight_invalid'
      ? 'course-card--invalid'
      : `course-card--${course.status}`;

  return (
    <article
      className={`card course-card ${cardStateClass}`}
      aria-label={`Môn học ${course.name}`}
    >
      <div className="course-card-top">
        <div className="course-card-header-row">
          <button
            type="button"
            className="course-expand-btn"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={handleToggleExpand}
          >
            {expanded ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
            <span className="course-title-group">
              <span className="course-name">{course.name}</span>
              {course.code && (
                <span className="course-code-pill">{course.code}</span>
              )}
              <span className="badge num">{formatNumberClean(course.credits)} TC</span>
              {course.retakeGroupId && (
                <span
                  className={`badge ${
                    retakeStatus === 'superseded'
                      ? 'badge-warning'
                      : 'badge-accent'
                  }`}
                >
                  {retakeStatus === 'superseded'
                    ? 'Học lại (đã thay thế)'
                    : 'Học lại'}
                </span>
              )}
            </span>
          </button>

          <div className="course-header-right">
            {evalResult.state === 'graded' &&
              evalResult.effectiveScore10 !== null &&
              evalResult.letter !== null &&
              evalResult.gpa4 !== null && (
                <span className="course-score-summary num">
                  <span>
                    {formatScore10(
                      evalResult.effectiveScore10,
                      activeProfile.settings.roundingMode,
                    )}
                  </span>
                  <span className="badge badge-success">
                    {evalResult.letter} ({formatScaleMax(evalResult.gpa4)})
                  </span>
                </span>
              )}

            {evalResult.state === 'incomplete' && (
              <span className="badge badge-accent num">
                Còn thiếu {formatNumberClean(evalResult.remainingWeight)}%
              </span>
            )}

            {evalResult.state === 'weight_invalid' && (
              <span className="badge badge-danger num" role="status">
                Tổng % hiện là {formatNumberClean(rawWeightSum)}% (cần 100%)
              </span>
            )}

            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label={`Xóa môn ${course.name}`}
              onClick={() => actions.deleteCourse(semesterId, course.id)}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="course-status-bar">
          <div
            className="status-pill-group"
            role="group"
            aria-label="Trạng thái môn học"
          >
            {STATUS_OPTIONS.map((option) => {
              const isActive = course.status === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={isActive}
                  className={`status-pill ${
                    isActive ? `status-pill--active-${option.value}` : ''
                  }`}
                  onClick={() =>
                    actions.updateCourse(semesterId, course.id, {
                      status: option.value,
                    })
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {expanded && (
        <div id={panelId} className="course-card-body">
          <div className="course-meta-grid">
            <div className="course-meta-wide">
              <label
                htmlFor={`${panelId}-name`}
                className="field-label"
              >
                Tên môn học
              </label>
              <DraftTextInput
                id={`${panelId}-name`}
                value={course.name}
                onCommit={(next) =>
                  actions.updateCourse(semesterId, course.id, {
                    name: next,
                  })
                }
              />
            </div>

            <div>
              <label
                htmlFor={`${panelId}-code`}
                className="field-label"
              >
                Mã môn (tùy chọn)
              </label>
              <input
                id={`${panelId}-code`}
                type="text"
                className="input"
                placeholder="VD: IT3011"
                value={course.code ?? ''}
                onChange={(e) => {
                  const raw = e.target.value;
                  actions.updateCourse(semesterId, course.id, {
                    code: raw.trim() === '' ? undefined : raw,
                  });
                }}
              />
            </div>

            <div>
              <label
                htmlFor={`${panelId}-credits`}
                className="field-label"
              >
                Số tín chỉ
              </label>
              <DraftNumericInput
                id={`${panelId}-credits`}
                ariaLabel="Số tín chỉ"
                value={course.credits}
                min={0.5}
                max={30}
                step="0.5"
                onCommit={(next) => {
                  if (next !== null && next > 0) {
                    actions.updateCourse(semesterId, course.id, { credits: next });
                  }
                }}
              />
            </div>

            <div className="course-meta-wide">
              <label
                htmlFor={`${panelId}-retake`}
                className="field-label"
              >
                Học lại cho môn...
              </label>
              <select
                id={`${panelId}-retake`}
                aria-label="Học lại cho môn"
                className="select"
                style={{ width: '100%' }}
                value={selectedRetakeTarget}
                onChange={(e) => handleRetakeChange(e.target.value)}
              >
                <option value="">Không (môn học mới)</option>
                {selectedRetakeTarget === '__unlinked__' && course.retakeGroupId && (
                  <option value="__unlinked__">
                    Nhóm học lại ({course.retakeGroupId})
                  </option>
                )}
                {resolvedOtherCourses.map((item) => (
                  <option key={item.course.id} value={item.course.id}>
                    {item.course.name}
                    {item.course.code ? ` (${item.course.code})` : ''} —{' '}
                    {item.semesterName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="course-components-section">
            <div className="course-components-toolbar">
              <div className="preset-pill-group" role="group" aria-label="Mẫu tỷ trọng nhanh">
                {COMPONENT_TEMPLATES.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      actions.applyComponentPreset(
                        semesterId,
                        course.id,
                        template.components,
                      )
                    }
                  >
                    {template.label}
                  </button>
                ))}
              </div>

              {evalResult.state !== 'weight_invalid' ? (
                <span className="badge badge-success num">
                  Tổng tỷ trọng: {formatNumberClean(rawWeightSum)}%
                </span>
              ) : (
                <span className="muted-text" style={{ color: 'var(--danger)' }}>
                  Điều chỉnh tỷ trọng các thành phần sao cho tổng bằng 100%.
                </span>
              )}
            </div>

            <div className="component-row-header" aria-hidden="true">
              <span>Thành phần</span>
              <span>Tỷ trọng (%)</span>
              <span>Điểm (0–10)</span>
              <span />
            </div>

            <div className="component-rows">
              {course.components.map((comp, idx) => (
                <div key={comp.id} className="component-row">
                  <DraftTextInput
                    ariaLabel={`Tên thành phần ${idx + 1}`}
                    value={comp.name}
                    onCommit={(next) =>
                      actions.updateComponent(semesterId, course.id, comp.id, {
                        name: next,
                      })
                    }
                  />

                  <DraftNumericInput
                    ariaLabel={`Tỷ trọng thành phần ${idx + 1} (${comp.name || 'chưa đặt tên'})`}
                    value={comp.weightPercent}
                    min={0}
                    max={100}
                    step="any"
                    onCommit={(next) => {
                      if (next !== null && next >= 0 && next <= 100) {
                        actions.updateComponent(semesterId, course.id, comp.id, {
                          weightPercent: next,
                        });
                      }
                    }}
                  />

                  <DraftNumericInput
                    ariaLabel={`Điểm thành phần ${idx + 1} (${comp.name || 'chưa đặt tên'})`}
                    value={comp.score}
                    allowEmptyNull
                    min={0}
                    max={10}
                    step="0.1"
                    placeholder="Trống"
                    onCommit={(next) =>
                      actions.updateComponent(semesterId, course.id, comp.id, {
                        score: next,
                      })
                    }
                  />

                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label={`Xóa thành phần ${idx + 1}`}
                    disabled={course.components.length <= 1}
                    onClick={() =>
                      actions.deleteComponent(semesterId, course.id, comp.id)
                    }
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>

            <div className="component-footer">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => actions.addComponent(semesterId, course.id)}
              >
                <Plus size={14} aria-hidden="true" />
                <span>+ Thêm thành phần</span>
              </button>
            </div>
          </div>

          {evalResult.state === 'incomplete' && reverseRows.length > 0 && (
            <section
              className="reverse-target-box"
              aria-label="Mục tiêu điểm thành phần còn lại"
            >
              <h4 className="reverse-target-title">
                {blankComponents.length === 1
                  ? `Điểm tối thiểu cần đạt cho ${
                      blankComponents[0].name || 'phần còn trống'
                    } (${formatNumberClean(blankComponents[0].weightPercent)}%)`
                  : `Điểm trung bình cần đạt cho các phần còn trống (tổng ${formatNumberClean(
                      evalResult.remainingWeight,
                    )}%)`}
              </h4>

              <div className="reverse-target-grid">
                {reverseRows.map((row) => {
                  const statusText =
                    row.status === 'guaranteed'
                      ? 'Đã chắc chắn (0.00)'
                      : row.status === 'achievable'
                        ? `≥ ${(row.requiredScore ?? 0).toFixed(2)}`
                        : 'Bất khả thi (>10)';

                  return (
                    <div
                      key={row.tier.id}
                      data-testid={`reverse-tier-${row.tier.letter}`}
                      className={`reverse-target-chip reverse-target-chip--${row.status}`}
                    >
                      <span className="reverse-target-tier">
                        {row.tier.letter}
                      </span>
                      <span className="reverse-target-value num">
                        {statusText}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </article>
  );
}
