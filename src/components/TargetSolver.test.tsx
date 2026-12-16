import { useEffect } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultProfile } from '../engine/presets';
import type { AppWorkspace, Course, Profile, Semester } from '../engine/types';
import type { StorageAdapter } from '../storage/adapter';
import { WorkspaceProvider, useWorkspaceStore } from '../state/useWorkspaceStore';
import { TargetSolver } from './TargetSolver';

afterEach(() => {
  cleanup();
});

function createMemoryAdapter(): StorageAdapter {
  return {
    loadWorkspace: async () => null,
    saveWorkspace: async () => ({ ok: true }),
  };
}

function makeCourse(overrides: Partial<Course> & Pick<Course, 'id'>): Course {
  return {
    name: `Môn ${overrides.id}`,
    credits: 3,
    status: 'completed',
    components: [{ id: `${overrides.id}-c1`, name: 'Cuối kỳ', weightPercent: 100, score: 8 }],
    ...overrides,
  };
}

function makeProfile(semesters: Semester[], overrides: Partial<Profile> = {}): Profile {
  const base = createDefaultProfile('Hồ sơ kiểm thử');
  return {
    ...base,
    semesters,
    ...overrides,
  };
}

function renderTargetSolver(profile: Profile, activeSemesterId = 'all') {
  const initialWorkspace: AppWorkspace = {
    schemaVersion: 1,
    activeProfileId: profile.id,
    profiles: [profile],
  };

  function Harness() {
    return <TargetSolver />;
  }

  return render(
    <WorkspaceProvider
      adapter={createMemoryAdapter()}
      initialWorkspace={initialWorkspace}
    >
      <SemesterSync activeSemesterId={activeSemesterId} />
      <Harness />
    </WorkspaceProvider>,
  );
}

function SemesterSync({ activeSemesterId }: { activeSemesterId: string }) {
  const { setActiveSemesterId } = useWorkspaceStore();
  useEffect(() => {
    setActiveSemesterId(activeSemesterId);
  }, [activeSemesterId, setActiveSemesterId]);
  return null;
}

describe('TargetSolver', () => {
  it('renders Official vs Projected GPA and positive, negative, and zero deltas when graded in_progress courses exist', () => {
    // Positive delta: 3.00 -> 3.50 (+0.50)
    const positiveProfile = makeProfile([
      {
        id: 's1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-b',
            credits: 3,
            status: 'completed',
            components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 7.0 }],
          }),
        ],
      },
      {
        id: 's2',
        name: 'Học kỳ 2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-a',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c2', name: 'Cuối kỳ', weightPercent: 100, score: 8.5 }],
          }),
        ],
      },
    ]);

    const { unmount } = renderTargetSolver(positiveProfile);
    const whatIfPositive = screen.getByRole('region', { name: /Giả lập What-If/i });
    expect(within(whatIfPositive).getByText('3.00')).toBeInTheDocument();
    expect(within(whatIfPositive).getByText('3.50')).toBeInTheDocument();
    expect(within(whatIfPositive).getByText('+0.50')).toBeInTheDocument();
    unmount();

    // Negative delta: 4.00 -> 3.50 (-0.50)
    const negativeProfile = makeProfile([
      {
        id: 's1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-a',
            credits: 3,
            status: 'completed',
            components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 8.5 }],
          }),
        ],
      },
      {
        id: 's2',
        name: 'Học kỳ 2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-b',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c2', name: 'Cuối kỳ', weightPercent: 100, score: 7.0 }],
          }),
        ],
      },
    ]);

    const negRender = renderTargetSolver(negativeProfile);
    const whatIfNegative = screen.getByRole('region', { name: /Giả lập What-If/i });
    expect(within(whatIfNegative).getByText('4.00')).toBeInTheDocument();
    expect(within(whatIfNegative).getByText('3.50')).toBeInTheDocument();
    expect(within(whatIfNegative).getByText('-0.50')).toBeInTheDocument();
    negRender.unmount();

    // Zero delta under highest retake policy when in_progress retake scores lower than completed
    const zeroProfile = makeProfile([
      {
        id: 's1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-b',
            retakeGroupId: 'grp-1',
            credits: 3,
            status: 'completed',
            components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 7.0 }],
          }),
        ],
      },
      {
        id: 's2',
        name: 'Học kỳ 2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-c',
            retakeGroupId: 'grp-1',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c2', name: 'Cuối kỳ', weightPercent: 100, score: 5.5 }],
          }),
        ],
      },
    ]);

    renderTargetSolver(zeroProfile);
    const whatIfZero = screen.getByRole('region', { name: /Giả lập What-If/i });
    expect(within(whatIfZero).getAllByText('3.00').length).toBeGreaterThanOrEqual(2);
    expect(within(whatIfZero).getByText('0.00')).toBeInTheDocument();
  });

  it('shows baseline toggle in custom_credits mode when graded in_progress courses exist and computes exact required GPA and tier', async () => {
    const user = userEvent.setup();
    const profile = makeProfile([
      {
        id: 's1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-b',
            credits: 4,
            status: 'completed',
            components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 7.0 }], // 3.0 -> 12 pts
          }),
        ],
      },
      {
        id: 's2',
        name: 'Học kỳ 2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-graded',
            credits: 2,
            status: 'in_progress',
            components: [{ id: 'c2', name: 'Cuối kỳ', weightPercent: 100, score: 8.5 }], // 4.0 -> 8 pts
          }),
          makeCourse({
            id: 'ip-incomplete',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c3', name: 'Cuối kỳ', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    renderTargetSolver(profile);

    // Baseline toggle is hidden in 'incomplete_courses' mode
    expect(
      screen.queryByRole('group', { name: /Nền tính/i }),
    ).not.toBeInTheDocument();

    const targetInput = screen.getByLabelText(/GPA mục tiêu/i);
    await user.clear(targetInput);
    await user.type(targetInput, '3.50');

    // (3.5 * 9 - 20) / 3 = 3.8333... -> 3.83, tier A
    expect(screen.getByText(/Nền tính:\s*3\.33\s*·\s*6 tín chỉ/i)).toBeInTheDocument();
    expect(screen.getByText(/Còn lại:\s*3 tín chỉ/i)).toBeInTheDocument();
    expect(screen.getByText(/Cần trung bình ≥ 3\.83 \/ 4\.0/i)).toBeInTheDocument();
    expect(screen.getByTestId('solver-min-tier')).toHaveTextContent('A');

    // Switch to custom_credits mode
    await user.click(
      screen.getByRole('button', { name: /Tín chỉ dự kiến thêm/i }),
    );

    const baselineGroup = screen.getByRole('group', { name: /Nền tính/i });
    expect(baselineGroup).toBeInTheDocument();
    expect(
      within(baselineGroup).getByRole('button', { name: /GPA dự kiến/i }),
    ).toHaveAttribute('aria-pressed', 'true');

    const plannedCreditsInput = screen.getByLabelText(/Số tín chỉ dự kiến thêm/i);
    await user.clear(plannedCreditsInput);
    await user.type(plannedCreditsInput, '6');

    await user.clear(targetInput);
    await user.type(targetInput, '3.05');

    // Projected baseline (6 TC, 20 pts): (3.05 * 12 - 20) / 6 = 2.7667 -> 2.77, tier B
    expect(screen.getByText(/Nền tính:\s*3\.33\s*·\s*6 tín chỉ/i)).toBeInTheDocument();
    expect(screen.getByText(/Cần trung bình ≥ 2\.77 \/ 4\.0/i)).toBeInTheDocument();
    expect(screen.getByTestId('solver-min-tier')).toHaveTextContent('B');

    // Switch baseline to official (4 TC, 12 pts)
    await user.click(
      within(baselineGroup).getByRole('button', {
        name: /GPA đã học \(chính thức\)/i,
      }),
    );

    // Official baseline: (3.05 * 10 - 12) / 6 = 3.0833 -> 3.08, tier B+
    expect(screen.getByText(/Nền tính:\s*3\.00\s*·\s*4 tín chỉ/i)).toBeInTheDocument();
    expect(screen.getByText(/Cần trung bình ≥ 3\.08 \/ 4\.0/i)).toBeInTheDocument();
    expect(screen.getByTestId('solver-min-tier')).toHaveTextContent('B+');
  });

  it('handles already_met, impossible, no_remaining_credits, invalid_target, and semester scope cleanly', async () => {
    const user = userEvent.setup();
    const profile = makeProfile([
      {
        id: 's1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-c',
            credits: 3,
            status: 'completed',
            components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 5.5 }], // 2.0
          }),
        ],
      },
      {
        id: 's2',
        name: 'Học kỳ 2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-a',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c2', name: 'Cuối kỳ', weightPercent: 100, score: 8.5 }], // 4.0
          }),
          makeCourse({
            id: 'ip-inc',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c3', name: 'Cuối kỳ', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    renderTargetSolver(profile, 's2');

    const targetInput = screen.getByLabelText(/GPA mục tiêu/i);

    // Cumulative: baseline (6 + 12)/6 = 3.00 over 6 TC, remaining 3 TC -> max = (18+12)/9 = 3.33
    await user.clear(targetInput);
    await user.type(targetInput, '3.60');
    expect(
      screen.getByText(/Không khả thi \(tối đa đạt 3\.33 \/ 4\.0\)/i),
    ).toBeInTheDocument();

    // Already met when target <= baseline*6 / 9 = 2.00
    await user.clear(targetInput);
    await user.type(targetInput, '1.80');
    expect(screen.getByText(/Đã vượt \/ đạt mục tiêu/i)).toBeInTheDocument();

    // Invalid target > 4.0
    await user.clear(targetInput);
    await user.type(targetInput, '4.5');
    expect(
      screen.getByText(/Mục tiêu không hợp lệ \(0 – 4\.0\)/i),
    ).toBeInTheDocument();

    // Switch to semester scope (s2 has 3 TC at 4.0 + 3 TC incomplete)
    await user.click(screen.getByRole('button', { name: /Kỳ đang chọn/i }));
    await user.clear(targetInput);
    await user.type(targetInput, '3.50');
    expect(screen.getByText(/Nền tính:\s*4\.00\s*·\s*3 tín chỉ/i)).toBeInTheDocument();
    expect(screen.getByText(/Cần trung bình ≥ 3\.00 \/ 4\.0/i)).toBeInTheDocument();
    expect(screen.getByTestId('solver-min-tier')).toHaveTextContent('B');

    // No remaining credits when custom_credits = 0
    await user.click(
      screen.getByRole('button', { name: /Tín chỉ dự kiến thêm/i }),
    );
    const plannedCreditsInput = screen.getByLabelText(/Số tín chỉ dự kiến thêm/i);
    await user.clear(plannedCreditsInput);
    await user.type(plannedCreditsInput, '0');
    expect(
      screen.getByText(/Chưa có tín chỉ còn lại để tính/i),
    ).toBeInTheDocument();
  });

  it('hides baseline toggle in custom_credits when no graded in_progress courses exist and handles official-null What-If', async () => {
    const user = userEvent.setup();
    const noGradedInProgressProfile = makeProfile([
      {
        id: 's1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-b',
            credits: 3,
            status: 'completed',
            components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 7.0 }],
          }),
          makeCourse({
            id: 'ip-inc',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c2', name: 'Cuối kỳ', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    const firstRender = renderTargetSolver(noGradedInProgressProfile);
    const whatIf = screen.getByRole('region', { name: /Giả lập What-If/i });
    expect(whatIf).toHaveTextContent(/Chưa có môn đang học đủ điểm/i);
    expect(whatIf).toHaveTextContent(/3\.00/);

    await user.click(
      screen.getByRole('button', { name: /Tín chỉ dự kiến thêm/i }),
    );
    expect(
      screen.queryByRole('group', { name: /Nền tính/i }),
    ).not.toBeInTheDocument();
    firstRender.unmount();

    // Only graded in_progress courses, no completed courses yet
    const onlyInProgressProfile = makeProfile([
      {
        id: 's1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          makeCourse({
            id: 'ip-a',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 8.5 }],
          }),
        ],
      },
    ]);

    renderTargetSolver(onlyInProgressProfile);
    const whatIfOnlyIp = screen.getByRole('region', { name: /Giả lập What-If/i });
    expect(within(whatIfOnlyIp).getByText('--')).toBeInTheDocument();
    expect(within(whatIfOnlyIp).getByText('4.00')).toBeInTheDocument();
    expect(within(whatIfOnlyIp).getByText('3 TC đang học')).toBeInTheDocument();
  });

  it('preserves 2-decimal custom scale gpa4 values in solver-min-tier and aligns What-If delta with displayed rounded GPAs', async () => {
    const user = userEvent.setup();

    // 1. Custom scale tier 3.75 + rounding-aligned positive delta (+0.02 from 3.44 -> 3.46)
    const customPositiveProfile = makeProfile(
      [
        {
          id: 's1',
          name: 'Học kỳ 1',
          order: 0,
          courses: [
            makeCourse({
              id: 'done-1',
              credits: 5,
              status: 'completed',
              components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 7.0 }], // 3.0 -> 15
            }),
            makeCourse({
              id: 'done-2',
              credits: 4,
              status: 'completed',
              components: [{ id: 'c2', name: 'Cuối kỳ', weightPercent: 100, score: 8.5 }], // 4.0 -> 16
            }),
          ],
        },
        {
          id: 's2',
          name: 'Học kỳ 2',
          order: 1,
          courses: [
            makeCourse({
              id: 'ip-1',
              credits: 3,
              status: 'in_progress',
              components: [{ id: 'c3', name: 'Cuối kỳ', weightPercent: 100, score: 8.0 }], // 3.5 -> 10.5
            }),
            makeCourse({
              id: 'ip-inc',
              credits: 3,
              status: 'in_progress',
              components: [{ id: 'c4', name: 'Cuối kỳ', weightPercent: 100, score: null }],
            }),
          ],
        },
      ],
      {
        gradingScale: [
          { id: 't-a', minScore10: 8.5, letter: 'A', gpa4: 4.0 },
          { id: 't-aminus', minScore10: 8.2, letter: 'A-', gpa4: 3.75 },
          { id: 't-bplus', minScore10: 8.0, letter: 'B+', gpa4: 3.5 },
          { id: 't-b', minScore10: 7.0, letter: 'B', gpa4: 3.0 },
          { id: 't-f', minScore10: 0, letter: 'F', gpa4: 0.0 },
        ],
      },
    );

    const first = renderTargetSolver(customPositiveProfile);
    const whatIfPos = screen.getByRole('region', { name: /Giả lập What-If/i });
    expect(within(whatIfPos).getByText('3.44')).toBeInTheDocument();
    expect(within(whatIfPos).getByText('3.46')).toBeInTheDocument();
    expect(within(whatIfPos).getByText('+0.02')).toBeInTheDocument();

    const targetInput = screen.getByLabelText(/GPA mục tiêu/i);
    await user.clear(targetInput);
    // Baseline 12 TC, 41.5 pts; remaining 3 TC -> for requiredGpa4 = 3.70 -> (41.5 + 11.1) / 15 = 3.50666... -> use target 3.50 => (52.5 - 41.5) / 3 = 3.6667 -> min tier A- (3.75)
    await user.type(targetInput, '3.50');
    expect(screen.getByTestId('solver-min-tier')).toHaveTextContent('A- (3.75)');
    first.unmount();

    // 2. Rounding-aligned zero delta when both official (22/7=3.1429) and projected (34.5/11=3.1364) display as 3.14
    const zeroDisplayedDiffProfile = makeProfile([
      {
        id: 's1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-a',
            credits: 4,
            status: 'completed',
            components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 8.5 }], // 4.0 -> 16
          }),
          makeCourse({
            id: 'done-c',
            credits: 3,
            status: 'completed',
            components: [{ id: 'c2', name: 'Cuối kỳ', weightPercent: 100, score: 5.5 }], // 2.0 -> 6
          }),
        ],
      },
      {
        id: 's2',
        name: 'Học kỳ 2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-b',
            credits: 3,
            status: 'in_progress',
            components: [{ id: 'c3', name: 'Cuối kỳ', weightPercent: 100, score: 7.0 }], // 3.0 -> 9
          }),
          makeCourse({
            id: 'ip-bplus',
            credits: 1,
            status: 'in_progress',
            components: [{ id: 'c4', name: 'Cuối kỳ', weightPercent: 100, score: 8.0 }], // 3.5 -> 3.5
          }),
        ],
      },
    ]);

    renderTargetSolver(zeroDisplayedDiffProfile);
    const whatIfFlat = screen.getByRole('region', { name: /Giả lập What-If/i });
    expect(within(whatIfFlat).getAllByText('3.14').length).toBeGreaterThanOrEqual(2);
    expect(within(whatIfFlat).getByText('0.00')).toBeInTheDocument();
  });
});
