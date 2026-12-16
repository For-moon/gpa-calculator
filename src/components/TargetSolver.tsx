import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowRight, Compass, TrendingUp } from 'lucide-react';
import { computeCumulativeGpa, evaluateCourse } from '../engine/calculator';
import { roundHalfUp } from '../engine/rounding';
import { solveTargetGpa } from '../engine/simulator';
import type { GpaSummary, TargetGpaResult } from '../engine/types';
import { useWorkspaceStore } from '../state/useWorkspaceStore';
import {
  formatCredits,
  formatGpa,
  formatScaleMax,
  formatScore10,
  getMaxScaleGpa4,
} from './gpaDisplay';
import '../styles/sidebar.css';

function formatDelta(
  officialGpa4: number,
  projectedGpa4: number,
): { text: string; sign: 'up' | 'down' | 'flat' } {
  const diff = roundHalfUp(
    roundHalfUp(projectedGpa4, 2) - roundHalfUp(officialGpa4, 2),
    2,
  );
  if (Math.abs(diff) < 0.005) {
    return { text: '0.00', sign: 'flat' };
  }
  if (diff > 0) {
    return { text: `+${diff.toFixed(2)}`, sign: 'up' };
  }
  return { text: diff.toFixed(2), sign: 'down' };
}

function WhatIfProjection({
  official,
  projected,
  hasGradedInProgress,
}: {
  official: GpaSummary;
  projected: GpaSummary;
  hasGradedInProgress: boolean;
}) {
  const delta =
    hasGradedInProgress && official.gpa4 !== null && projected.gpa4 !== null
      ? formatDelta(official.gpa4, projected.gpa4)
      : null;

  return (
    <section className="whatif-box" aria-label="Giả lập What-If">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.35rem',
          fontSize: '0.8125rem',
          fontWeight: 600,
          color: 'var(--text-primary)',
        }}
      >
        <TrendingUp size={15} aria-hidden="true" />
        <span>Giả lập What-If (Môn đang học)</span>
      </div>

      {hasGradedInProgress && projected.gpa4 !== null ? (
        <div className="whatif-comparison">
          <div className="whatif-pair">
            <div className="whatif-stat">
              <span className="whatif-stat-label">Chính thức</span>
              <span className="whatif-stat-value num">
                {formatGpa(official.gpa4)}
              </span>
            </div>
            <ArrowRight
              size={15}
              className="whatif-arrow"
              aria-hidden="true"
            />
            <div className="whatif-stat">
              <span className="whatif-stat-label">Dự kiến</span>
              <span className="whatif-stat-value num">
                {formatGpa(projected.gpa4)}
              </span>
            </div>
          </div>

          {delta ? (
            <span
              className={`badge num ${
                delta.sign === 'up'
                  ? 'badge-success'
                  : delta.sign === 'down'
                    ? 'badge-danger'
                    : ''
              }`}
            >
              {delta.text}
            </span>
          ) : (
            <span className="badge badge-accent num">
              {formatCredits(projected.countedCredits)} TC đang học
            </span>
          )}
        </div>
      ) : (
        <p className="muted-text">
          Chưa có môn đang học đủ điểm. GPA dự kiến hiện trùng khớp với GPA
          chính thức ({formatGpa(official.gpa4)}).
        </p>
      )}
    </section>
  );
}

function TargetSolverResult({
  result,
  parsedTarget,
  maxScaleLabel,
  remainingMode,
}: {
  result: TargetGpaResult;
  parsedTarget: number;
  maxScaleLabel: string;
  remainingMode: 'incomplete_courses' | 'custom_credits';
}) {
  return (
    <div className="solver-result" aria-live="polite">
      <div className="solver-baseline-line num">
        <span>
          Nền tính: {formatGpa(result.baselineGpa4)} ·{' '}
          {formatCredits(result.baselineCredits)} tín chỉ
        </span>
        <span>Còn lại: {formatCredits(result.remainingCredits)} tín chỉ</span>
      </div>

      {result.status === 'already_met' && (
        <>
          <div className="solver-status-row">
            <span className="badge badge-success">Đã vượt / đạt mục tiêu</span>
          </div>
          <p className="solver-detail-text">
            Với nền hiện tại, mục tiêu{' '}
            <strong className="num">{parsedTarget.toFixed(2)}</strong> đã được
            đảm bảo (tối đa đạt{' '}
            <span className="num">
              {formatGpa(result.maxAchievableGpa4)} / {maxScaleLabel}
            </span>
            ).
          </p>
        </>
      )}

      {result.status === 'achievable' && (
        <>
          <div className="solver-status-row">
            <span className="badge badge-accent num">
              Cần trung bình ≥ {formatGpa(result.requiredGpa4)} /{' '}
              {maxScaleLabel}
            </span>
            {result.minEquivalentTier && (
              <span
                className="badge badge-accent"
                data-testid="solver-min-tier"
              >
                Tối thiểu: {result.minEquivalentTier.letter} (
                {formatScaleMax(result.minEquivalentTier.gpa4)})
              </span>
            )}
          </div>
          <p className="solver-detail-text">
            {result.minEquivalentTier ? (
              <>
                Mức điểm chữ tối thiểu tương đương là{' '}
                <strong>{result.minEquivalentTier.letter}</strong> (từ{' '}
                <span className="num">
                  {formatScore10(result.minEquivalentTier.minScore10)}
                </span>{' '}
                hệ 10).{' '}
              </>
            ) : null}
            Tối đa có thể đạt:{' '}
            <span className="num">
              {formatGpa(result.maxAchievableGpa4)} / {maxScaleLabel}
            </span>
            .
          </p>
        </>
      )}

      {result.status === 'impossible' && (
        <>
          <div className="solver-status-row">
            <span className="badge badge-danger num">
              Không khả thi (tối đa đạt {formatGpa(result.maxAchievableGpa4)} /{' '}
              {maxScaleLabel})
            </span>
          </div>
          <p className="solver-detail-text">
            Ngay cả khi đạt tối đa <span className="num">{maxScaleLabel}</span>{' '}
            ở toàn bộ{' '}
            <span className="num">{formatCredits(result.remainingCredits)}</span>{' '}
            tín chỉ còn lại, GPA cao nhất chỉ đạt{' '}
            <span className="num">{formatGpa(result.maxAchievableGpa4)}</span>.
          </p>
        </>
      )}

      {result.status === 'no_remaining_credits' && (
        <>
          <div className="solver-status-row">
            <span className="badge badge-warning">
              Chưa có tín chỉ còn lại để tính
            </span>
          </div>
          <p className="solver-detail-text">
            {remainingMode === 'incomplete_courses'
              ? 'Chưa có môn đang học nào còn thiếu điểm thành phần. Hãy chuyển sang "Tín chỉ dự kiến thêm" hoặc thêm môn đang học.'
              : 'Nhập số tín chỉ dự kiến lớn hơn 0 để tính mức GPA cần đạt.'}
          </p>
        </>
      )}

      {result.status === 'invalid_target' && (
        <>
          <div className="solver-status-row">
            <span className="badge badge-danger">
              Mục tiêu không hợp lệ (0 – {maxScaleLabel})
            </span>
          </div>
          <p className="solver-detail-text">
            Vui lòng nhập GPA mục tiêu trong khoảng từ 0 đến{' '}
            <span className="num">{maxScaleLabel}</span>.
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Renders the What-If cumulative projection block (official vs projected GPA with delta)
 * and the interactive Target GPA solver across cumulative or per-semester scopes.
 */
export function TargetSolver() {
  const { activeProfile, activeSemesterId } = useWorkspaceStore();

  const targetInputId = useId();
  const customCreditsId = useId();
  const semesterSelectId = useId();

  const [scope, setScope] = useState<'cumulative' | 'semester'>('cumulative');
  const [selectedSemesterId, setSelectedSemesterId] = useState<string>('');
  const [targetInput, setTargetInput] = useState<string>('3.20');
  const [remainingMode, setRemainingMode] = useState<
    'incomplete_courses' | 'custom_credits'
  >('incomplete_courses');
  const [customCreditsInput, setCustomCreditsInput] = useState<string>('15');
  const [customBaseline, setCustomBaseline] = useState<'projected' | 'official'>(
    'projected',
  );

  const sortedSemesters = useMemo(
    () => [...activeProfile.semesters].sort((a, b) => a.order - b.order),
    [activeProfile.semesters],
  );

  useEffect(() => {
    if (activeSemesterId !== 'all') {
      setSelectedSemesterId(activeSemesterId);
    }
  }, [activeSemesterId]);

  const effectiveScope: 'cumulative' | 'semester' =
    sortedSemesters.length === 0 ? 'cumulative' : scope;

  const effectiveSemesterId = useMemo(() => {
    if (sortedSemesters.length === 0) {
      return undefined;
    }
    if (sortedSemesters.some((s) => s.id === selectedSemesterId)) {
      return selectedSemesterId;
    }
    if (
      activeSemesterId !== 'all' &&
      sortedSemesters.some((s) => s.id === activeSemesterId)
    ) {
      return activeSemesterId;
    }
    return sortedSemesters[sortedSemesters.length - 1].id;
  }, [sortedSemesters, selectedSemesterId, activeSemesterId]);

  const cumulative = useMemo(
    () =>
      computeCumulativeGpa(
        activeProfile.semesters,
        activeProfile.gradingScale,
        activeProfile.settings,
      ),
    [activeProfile.semesters, activeProfile.gradingScale, activeProfile.settings],
  );

  const hasGradedInProgress = useMemo(
    () =>
      activeProfile.semesters.some((semester) =>
        semester.courses.some((course) => {
          if (
            course.status !== 'in_progress' ||
            !Number.isFinite(course.credits) ||
            course.credits <= 0
          ) {
            return false;
          }
          const evalResult = evaluateCourse(
            course,
            activeProfile.gradingScale,
            activeProfile.settings.roundingMode,
          );
          return evalResult.state === 'graded';
        }),
      ),
    [
      activeProfile.semesters,
      activeProfile.gradingScale,
      activeProfile.settings.roundingMode,
    ],
  );

  const maxScaleGpa4 = useMemo(
    () => getMaxScaleGpa4(activeProfile.gradingScale),
    [activeProfile.gradingScale],
  );
  const maxScaleLabel = formatScaleMax(maxScaleGpa4);

  const showBaselineToggle =
    effectiveScope === 'cumulative' &&
    remainingMode === 'custom_credits' &&
    hasGradedInProgress;

  const parsedTarget =
    targetInput.trim() === '' ? Number.NaN : Number(targetInput);
  const parsedCustomCreditsRaw =
    customCreditsInput.trim() === '' ? 0 : Number(customCreditsInput);
  const parsedCustomCredits =
    Number.isFinite(parsedCustomCreditsRaw) && parsedCustomCreditsRaw > 0
      ? parsedCustomCreditsRaw
      : 0;

  const result = useMemo(
    () =>
      solveTargetGpa(activeProfile, {
        scope: effectiveScope,
        semesterId:
          effectiveScope === 'semester' ? effectiveSemesterId : undefined,
        targetGpa4: parsedTarget,
        remainingMode,
        customCredits:
          remainingMode === 'custom_credits' ? parsedCustomCredits : undefined,
        customBaseline: showBaselineToggle ? customBaseline : undefined,
      }),
    [
      activeProfile,
      effectiveScope,
      effectiveSemesterId,
      parsedTarget,
      remainingMode,
      parsedCustomCredits,
      showBaselineToggle,
      customBaseline,
    ],
  );

  return (
    <section className="card solver-card" aria-labelledby="target-solver-heading">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <h2
          id="target-solver-heading"
          className="card-title"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
        >
          <Compass size={17} aria-hidden="true" />
          <span>Giả lập &amp; Mục tiêu GPA</span>
        </h2>
      </div>

      <WhatIfProjection
        official={cumulative.official}
        projected={cumulative.projected}
        hasGradedInProgress={hasGradedInProgress}
      />

      <section className="solver-section" aria-label="Phân tích điểm mục tiêu">
        <div className="solver-field">
          <span className="field-label" style={{ marginBottom: 0 }}>
            Phạm vi mục tiêu
          </span>
          <div
            className="toggle-pill-group"
            role="group"
            aria-label="Phạm vi mục tiêu"
          >
            <button
              type="button"
              aria-pressed={effectiveScope === 'cumulative'}
              className={`toggle-pill ${
                effectiveScope === 'cumulative' ? 'toggle-pill--active' : ''
              }`}
              onClick={() => setScope('cumulative')}
            >
              Tích lũy toàn khóa
            </button>
            <button
              type="button"
              aria-pressed={effectiveScope === 'semester'}
              disabled={sortedSemesters.length === 0}
              className={`toggle-pill ${
                effectiveScope === 'semester' ? 'toggle-pill--active' : ''
              }`}
              onClick={() => setScope('semester')}
            >
              Kỳ đang chọn
            </button>
          </div>
        </div>

        {effectiveScope === 'semester' && sortedSemesters.length > 0 && (
          <div className="solver-field">
            <label
              htmlFor={semesterSelectId}
              className="field-label"
              style={{ marginBottom: 0 }}
            >
              Học kỳ áp dụng
            </label>
            <select
              id={semesterSelectId}
              aria-label="Học kỳ áp dụng"
              className="select"
              style={{ width: '100%' }}
              value={effectiveSemesterId ?? ''}
              onChange={(e) => setSelectedSemesterId(e.target.value)}
            >
              {sortedSemesters.map((sem) => (
                <option key={sem.id} value={sem.id}>
                  {sem.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="solver-field">
          <label
            htmlFor={targetInputId}
            className="field-label"
            style={{ marginBottom: 0 }}
          >
            GPA mục tiêu (hệ {maxScaleLabel})
          </label>
          <input
            id={targetInputId}
            type="number"
            step="0.01"
            min={0}
            max={maxScaleGpa4}
            className="input num"
            value={targetInput}
            onChange={(e) => setTargetInput(e.target.value)}
          />
        </div>

        <div className="solver-field">
          <span className="field-label" style={{ marginBottom: 0 }}>
            Tín chỉ còn lại
          </span>
          <div
            className="toggle-pill-group"
            role="group"
            aria-label="Nguồn tín chỉ còn lại"
          >
            <button
              type="button"
              aria-pressed={remainingMode === 'incomplete_courses'}
              className={`toggle-pill ${
                remainingMode === 'incomplete_courses'
                  ? 'toggle-pill--active'
                  : ''
              }`}
              onClick={() => setRemainingMode('incomplete_courses')}
            >
              Môn đang học chưa đủ điểm
            </button>
            <button
              type="button"
              aria-pressed={remainingMode === 'custom_credits'}
              className={`toggle-pill ${
                remainingMode === 'custom_credits' ? 'toggle-pill--active' : ''
              }`}
              onClick={() => setRemainingMode('custom_credits')}
            >
              Tín chỉ dự kiến thêm
            </button>
          </div>
        </div>

        {remainingMode === 'custom_credits' && (
          <div className="solver-field">
            <label
              htmlFor={customCreditsId}
              className="field-label"
              style={{ marginBottom: 0 }}
            >
              Số tín chỉ dự kiến thêm
            </label>
            <input
              id={customCreditsId}
              type="number"
              step="1"
              min={0}
              className="input num"
              value={customCreditsInput}
              onChange={(e) => setCustomCreditsInput(e.target.value)}
            />
          </div>
        )}

        {showBaselineToggle && (
          <div className="solver-field">
            <span className="field-label" style={{ marginBottom: 0 }}>
              Nền tính
            </span>
            <div
              className="toggle-pill-group"
              role="group"
              aria-label="Nền tính"
            >
              <button
                type="button"
                aria-pressed={customBaseline === 'projected'}
                className={`toggle-pill ${
                  customBaseline === 'projected' ? 'toggle-pill--active' : ''
                }`}
                onClick={() => setCustomBaseline('projected')}
              >
                GPA dự kiến
              </button>
              <button
                type="button"
                aria-pressed={customBaseline === 'official'}
                className={`toggle-pill ${
                  customBaseline === 'official' ? 'toggle-pill--active' : ''
                }`}
                onClick={() => setCustomBaseline('official')}
              >
                GPA đã học (chính thức)
              </button>
            </div>
          </div>
        )}

        <TargetSolverResult
          result={result}
          parsedTarget={parsedTarget}
          maxScaleLabel={maxScaleLabel}
          remainingMode={remainingMode}
        />
      </section>
    </section>
  );
}
