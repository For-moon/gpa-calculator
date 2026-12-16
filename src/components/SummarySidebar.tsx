import { useMemo } from 'react';
import { computeCumulativeGpa, computeSemesterGpa } from '../engine/calculator';
import type { RetakePolicy, RoundingMode } from '../engine/types';
import { useWorkspaceStore } from '../state/useWorkspaceStore';
import {
  formatCredits,
  formatGpa,
  formatScaleMax,
  getMaxScaleGpa4,
  hasGradedInProgressInSemester,
} from './gpaDisplay';
import { TargetSolver } from './TargetSolver';
import '../styles/sidebar.css';

const ROUNDING_OPTIONS: Array<{ value: RoundingMode; label: string }> = [
  { value: '1_decimal', label: '1 số lẻ (8.45 → 8.5)' },
  { value: '2_decimals', label: '2 số lẻ' },
  { value: 'none', label: 'Không làm tròn' },
];

const RETAKE_OPTIONS: Array<{ value: RetakePolicy; label: string }> = [
  { value: 'highest', label: 'Lấy điểm cao nhất' },
  { value: 'latest', label: 'Lấy lần gần nhất' },
];

/**
 * Sticky right dashboard column showing official cumulative KPIs, active semester GPA,
 * quick rounding/retake profile settings toggles, and the What-If + Target GPA solver.
 */
export function SummarySidebar() {
  const { activeProfile, activeSemesterId, actions } = useWorkspaceStore();

  const sortedSemesters = useMemo(
    () => [...activeProfile.semesters].sort((a, b) => a.order - b.order),
    [activeProfile.semesters],
  );

  const cumulative = useMemo(
    () =>
      computeCumulativeGpa(
        activeProfile.semesters,
        activeProfile.gradingScale,
        activeProfile.settings,
      ),
    [activeProfile.semesters, activeProfile.gradingScale, activeProfile.settings],
  );

  const maxScaleGpa4 = useMemo(
    () => getMaxScaleGpa4(activeProfile.gradingScale),
    [activeProfile.gradingScale],
  );

  const activeSemester = useMemo(
    () =>
      activeSemesterId === 'all'
        ? null
        : sortedSemesters.find((s) => s.id === activeSemesterId) ?? null,
    [activeSemesterId, sortedSemesters],
  );

  const latestSemester =
    sortedSemesters.length > 0
      ? sortedSemesters[sortedSemesters.length - 1]
      : null;

  const displaySemester = activeSemester ?? latestSemester;

  const displaySummary = useMemo(
    () =>
      displaySemester
        ? computeSemesterGpa(
            displaySemester,
            activeProfile.gradingScale,
            activeProfile.settings.roundingMode,
          )
        : null,
    [
      displaySemester,
      activeProfile.gradingScale,
      activeProfile.settings.roundingMode,
    ],
  );

  const displayHasGradedInProgress = useMemo(
    () =>
      hasGradedInProgressInSemester(displaySemester, displaySummary?.evaluations),
    [displaySemester, displaySummary],
  );

  return (
    <aside
      className="dashboard-sidebar"
      aria-label="Tổng kết và giả lập GPA"
    >
      {/* Card 1: Tổng kết GPA */}
      <section className="card summary-card" aria-labelledby="summary-gpa-heading">
        <h2 id="summary-gpa-heading" className="card-title">
          Tổng kết GPA
        </h2>

        <div className="kpi-hero">
          <span className="kpi-label">GPA Tích lũy (Chính thức)</span>
          <div className="kpi-main-row">
            <span data-testid="official-gpa4" className="kpi-value num">
              {formatGpa(cumulative.official.gpa4)}
            </span>
            <span className="kpi-scale num">
              / {formatScaleMax(maxScaleGpa4)}
            </span>
          </div>
          <div className="kpi-meta-row num">
            <span>Hệ 10: {formatGpa(cumulative.official.gpa10)}</span>
            <span>·</span>
            <span>
              {formatCredits(cumulative.official.countedCredits)} tín chỉ (
              {cumulative.official.courseCount} môn)
            </span>
          </div>
          {cumulative.nonGpaCredits > 0 && (
            <div>
              <span className="badge num">
                Không tính GPA: {formatCredits(cumulative.nonGpaCredits)} tín chỉ
              </span>
            </div>
          )}
        </div>

        {/* Active Semester GPA card */}
        <div
          className="summary-semester-box"
          data-testid="active-semester-summary"
        >
          {activeSemester && displaySummary ? (
            <>
              <h3 className="summary-semester-title">
                Kỳ đang chọn: {activeSemester.name}
              </h3>
              <p className="summary-semester-line num">
                Chính thức:{' '}
                <strong>{formatGpa(displaySummary.official.gpa4)}</strong> (Hệ
                10: {formatGpa(displaySummary.official.gpa10)}) ·{' '}
                {formatCredits(displaySummary.official.countedCredits)} tín chỉ
              </p>
              {displayHasGradedInProgress &&
                displaySummary.projected.gpa4 !== null && (
                  <p className="summary-semester-line num">
                    Dự kiến kỳ này:{' '}
                    <strong>{formatGpa(displaySummary.projected.gpa4)}</strong>{' '}
                    (Hệ 10: {formatGpa(displaySummary.projected.gpa10)}) ·{' '}
                    {formatCredits(displaySummary.projected.countedCredits)} tín
                    chỉ
                  </p>
                )}
              {displaySummary.nonGpaCredits > 0 && (
                <p className="summary-semester-line num">
                  Không tính GPA kỳ này:{' '}
                  {formatCredits(displaySummary.nonGpaCredits)} tín chỉ
                </p>
              )}
            </>
          ) : latestSemester && displaySummary ? (
            <>
              <h3 className="summary-semester-title">
                Tổng quan học kỳ ({sortedSemesters.length} kỳ)
              </h3>
              <p className="summary-semester-line num">
                Kỳ gần nhất ({latestSemester.name}): Chính thức{' '}
                <strong>{formatGpa(displaySummary.official.gpa4)}</strong>
                {displayHasGradedInProgress &&
                  displaySummary.projected.gpa4 !== null && (
                    <>
                      {' '}
                      · Dự kiến{' '}
                      <strong>
                        {formatGpa(displaySummary.projected.gpa4)}
                      </strong>
                    </>
                  )}
              </p>
            </>
          ) : (
            <p className="summary-semester-line">
              Chưa có học kỳ. Hãy thêm học kỳ đầu tiên hoặc tải dữ liệu mẫu để xem
              chi tiết theo từng kỳ.
            </p>
          )}
        </div>

        {/* Quick profile settings toggles */}
        <div className="summary-settings-group">
          <div>
            <span className="field-label">Làm tròn điểm môn</span>
            <div
              className="toggle-pill-group"
              role="group"
              aria-label="Làm tròn điểm môn"
            >
              {ROUNDING_OPTIONS.map((opt) => {
                const isActive = activeProfile.settings.roundingMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={isActive}
                    className={`toggle-pill ${isActive ? 'toggle-pill--active' : ''}`}
                    onClick={() =>
                      actions.updateSettings({ roundingMode: opt.value })
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="field-label">Chính sách học lại</span>
            <div
              className="toggle-pill-group"
              role="group"
              aria-label="Chính sách học lại"
            >
              {RETAKE_OPTIONS.map((opt) => {
                const isActive = activeProfile.settings.retakePolicy === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={isActive}
                    className={`toggle-pill ${isActive ? 'toggle-pill--active' : ''}`}
                    onClick={() =>
                      actions.updateSettings({ retakePolicy: opt.value })
                    }
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Card 2: TargetSolver */}
      <TargetSolver />
    </aside>
  );
}
