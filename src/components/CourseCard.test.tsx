import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultProfile } from '../engine/presets';
import type { AppWorkspace, Profile } from '../engine/types';
import type { StorageAdapter } from '../storage/adapter';
import { LocalStorageAdapter, WORKSPACE_STORAGE_KEY } from '../storage/localStorage';
import { WorkspaceProvider, useWorkspaceStore } from '../state/useWorkspaceStore';
import { CourseCard } from './CourseCard';
import { CourseList } from './CourseList';
import { SemesterTabs } from './SemesterTabs';

afterEach(() => {
  cleanup();
});

function createMemoryAdapter(): StorageAdapter {
  return {
    loadWorkspace: async () => null,
    saveWorkspace: async () => ({ ok: true }),
  };
}

function buildTestProfile(overrides?: Partial<Profile>): Profile {
  const base = createDefaultProfile('Hồ sơ test');
  return {
    ...base,
    semesters: [
      {
        id: 'sem-1',
        name: 'Học kỳ 1',
        order: 0,
        courses: [
          {
            id: 'course-old',
            name: 'Triết học Mác - Lênin',
            code: 'SS1110',
            credits: 3,
            status: 'completed',
            components: [
              { id: 'c1', name: 'Chuyên cần', weightPercent: 10, score: 8 },
              { id: 'c2', name: 'Giữa kỳ', weightPercent: 30, score: 6 },
              { id: 'c3', name: 'Cuối kỳ', weightPercent: 60, score: 5 },
            ],
          },
        ],
      },
      {
        id: 'sem-2',
        name: 'Học kỳ 2',
        order: 1,
        courses: [
          {
            id: 'course-target',
            name: 'Cấu trúc dữ liệu',
            code: 'IT3011',
            credits: 3,
            status: 'in_progress',
            components: [
              { id: 't1', name: 'Chuyên cần', weightPercent: 10, score: null },
              { id: 't2', name: 'Giữa kỳ', weightPercent: 30, score: null },
              { id: 't3', name: 'Cuối kỳ', weightPercent: 60, score: null },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function StoreStateProbe({
  semesterId,
  courseId,
}: {
  semesterId: string;
  courseId: string;
}) {
  const { activeProfile } = useWorkspaceStore();
  const sem = activeProfile.semesters.find((s) => s.id === semesterId);
  const course = sem?.courses.find((c) => c.id === courseId);
  return (
    <div data-testid="store-probe">
      <span data-testid="probe-status">{course?.status ?? ''}</span>
      <span data-testid="probe-retake">{course?.retakeGroupId ?? ''}</span>
      <span data-testid="probe-other-retake">
        {activeProfile.semesters[0]?.courses[0]?.retakeGroupId ?? ''}
      </span>
    </div>
  );
}

function CourseCardHarness({
  profile,
  semesterId = 'sem-2',
  courseId = 'course-target',
  defaultExpanded = true,
}: {
  profile: Profile;
  semesterId?: string;
  courseId?: string;
  defaultExpanded?: boolean;
}) {
  const initialWorkspace: AppWorkspace = {
    schemaVersion: 1,
    activeProfileId: profile.id,
    profiles: [profile],
  };

  function Inner() {
    const { activeProfile } = useWorkspaceStore();
    const sem = activeProfile.semesters.find((s) => s.id === semesterId)!;
    const course = sem.courses.find((c) => c.id === courseId)!;
    return (
      <>
        <CourseCard
          semesterId={semesterId}
          course={course}
          defaultExpanded={defaultExpanded}
        />
        <StoreStateProbe semesterId={semesterId} courseId={courseId} />
      </>
    );
  }

  return (
    <WorkspaceProvider
      adapter={createMemoryAdapter()}
      initialWorkspace={initialWorkspace}
    >
      <Inner />
    </WorkspaceProvider>
  );
}

describe('CourseCard', () => {
  it('displays warning badge when component weights sum != 100% and clears warning when corrected to 100%', async () => {
    const user = userEvent.setup();
    const profile = buildTestProfile();
    profile.semesters[1].courses[0] = {
      id: 'course-weight',
      name: 'Giải tích 2',
      credits: 4,
      status: 'in_progress',
      components: [
        { id: 'w1', name: 'Chuyên cần', weightPercent: 10, score: 9 },
        { id: 'w2', name: 'Giữa kỳ', weightPercent: 30, score: 8 },
        { id: 'w3', name: 'Cuối kỳ', weightPercent: 40, score: 8 },
      ],
    };

    render(
      <CourseCardHarness
        profile={profile}
        semesterId="sem-2"
        courseId="course-weight"
      />,
    );

    expect(
      screen.getByText(/Tổng % hiện là 80% \(cần 100%\)/i),
    ).toBeInTheDocument();

    const thirdWeightInput = screen.getByLabelText(/Tỷ trọng thành phần 3/i);
    await user.clear(thirdWeightInput);
    await user.type(thirdWeightInput, '60');

    expect(
      screen.queryByText(/Tổng % hiện là/i),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Tổng tỷ trọng: 100%/i)).toBeInTheDocument();
  });

  it('displays actual raw sum when a single component exceeds 100% (e.g., 120%)', () => {
    const profile = buildTestProfile();
    profile.semesters[1].courses[0] = {
      id: 'course-overweight',
      name: 'Vật lý đại cương',
      credits: 3,
      status: 'in_progress',
      components: [
        { id: 'o1', name: 'Giữa kỳ', weightPercent: 110, score: 8 },
        { id: 'o2', name: 'Cuối kỳ', weightPercent: 10, score: 8 },
      ],
    };

    render(
      <CourseCardHarness
        profile={profile}
        semesterId="sem-2"
        courseId="course-overweight"
      />,
    );

    expect(
      screen.getByText(/Tổng % hiện là 120% \(cần 100%\)/i),
    ).toBeInTheDocument();
  });

  it('renders inline reverse target table with exact minimum Final score (8.84 for A under 1-decimal rounding)', async () => {
    const user = userEvent.setup();
    const profile = buildTestProfile();

    render(<CourseCardHarness profile={profile} />);

    const score1 = screen.getByLabelText(/Điểm thành phần 1/i);
    const score2 = screen.getByLabelText(/Điểm thành phần 2/i);

    await user.type(score1, '9');
    await user.type(score2, '7.5');

    expect(
      screen.getByText(/Điểm tối thiểu cần đạt cho Cuối kỳ \(60%\)/i),
    ).toBeInTheDocument();

    const reverseSection = screen.getByRole('region', {
      name: /Mục tiêu điểm thành phần còn lại/i,
    });
    const tierAItem = within(reverseSection).getByTestId('reverse-tier-A');
    expect(tierAItem).toHaveTextContent('≥ 8.84');

    const tierBPlusItem = within(reverseSection).getByTestId('reverse-tier-B+');
    expect(tierBPlusItem).toHaveTextContent('≥ 8.00');
  });

  it('shows multi-blank header when 2+ components are empty', () => {
    const profile = buildTestProfile();
    profile.semesters[1].courses[0].components[0].score = 9;

    render(<CourseCardHarness profile={profile} />);

    expect(
      screen.getByText(
        /Điểm trung bình cần đạt cho các phần còn trống \(tổng 90%\)/i,
      ),
    ).toBeInTheDocument();
  });

  it('displays guaranteed and impossible states in reverse target table', () => {
    const profile = buildTestProfile();
    profile.semesters[1].courses[0].components = [
      { id: 'r1', name: 'Chuyên cần', weightPercent: 50, score: 4.0 },
      { id: 'r2', name: 'Cuối kỳ', weightPercent: 50, score: null },
    ];

    render(<CourseCardHarness profile={profile} />);

    const reverseSection = screen.getByRole('region', {
      name: /Mục tiêu điểm thành phần còn lại/i,
    });
    expect(within(reverseSection).getByTestId('reverse-tier-A')).toHaveTextContent(
      'Bất khả thi (>10)',
    );
    expect(within(reverseSection).getByTestId('reverse-tier-F')).toHaveTextContent(
      'Đã chắc chắn (0.00)',
    );
  });

  it('switches course status cleanly between Đã học, Đang học · Giả lập, and Không tính GPA', async () => {
    const user = userEvent.setup();
    const profile = buildTestProfile();

    render(<CourseCardHarness profile={profile} />);

    expect(screen.getByTestId('probe-status')).toHaveTextContent('in_progress');

    const statusGroup = screen.getByRole('group', {
      name: 'Trạng thái môn học',
    });

    await user.click(
      within(statusGroup).getByRole('button', { name: 'Đã học' }),
    );
    expect(screen.getByTestId('probe-status')).toHaveTextContent('completed');

    await user.click(
      within(statusGroup).getByRole('button', { name: 'Không tính GPA' }),
    );
    expect(screen.getByTestId('probe-status')).toHaveTextContent('excluded');

    await user.click(
      within(statusGroup).getByRole('button', { name: 'Đang học · Giả lập' }),
    );
    expect(screen.getByTestId('probe-status')).toHaveTextContent('in_progress');
  });

  it('links, switches, and unlinks retakeGroupId two-way without leaving 1-member orphan groups', async () => {
    const user = userEvent.setup();
    const profile = buildTestProfile();
    profile.semesters[0].courses.push({
      id: 'course-alt',
      name: 'Vật lý 1',
      code: 'PH1110',
      credits: 3,
      status: 'completed',
      components: [{ id: 'a1', name: 'Cuối kỳ', weightPercent: 100, score: 5 }],
    });

    const initialWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: profile.id,
      profiles: [profile],
    };

    function RetakeProbeHarness() {
      const { activeProfile } = useWorkspaceStore();
      const sem1 = activeProfile.semesters[0];
      const sem2 = activeProfile.semesters[1];
      const target = sem2.courses.find((c) => c.id === 'course-target')!;
      const oldCourse = sem1.courses.find((c) => c.id === 'course-old')!;
      const altCourse = sem1.courses.find((c) => c.id === 'course-alt')!;
      return (
        <>
          <CourseCard
            semesterId="sem-2"
            course={target}
            defaultExpanded={true}
          />
          <span data-testid="probe-retake">{target.retakeGroupId ?? ''}</span>
          <span data-testid="probe-other-retake">
            {oldCourse.retakeGroupId ?? ''}
          </span>
          <span data-testid="probe-alt-retake">
            {altCourse.retakeGroupId ?? ''}
          </span>
        </>
      );
    }

    render(
      <WorkspaceProvider
        adapter={createMemoryAdapter()}
        initialWorkspace={initialWorkspace}
      >
        <RetakeProbeHarness />
      </WorkspaceProvider>,
    );

    const retakeSelect = screen.getByLabelText(/Học lại cho môn/i);

    // Link course-target -> course-old
    await user.selectOptions(retakeSelect, 'course-old');
    expect(screen.getByTestId('probe-retake')).toHaveTextContent(
      'retake-course-old',
    );
    expect(screen.getByTestId('probe-other-retake')).toHaveTextContent(
      'retake-course-old',
    );

    // Switch course-target -> course-alt: old 1-member partner must be cleared
    await user.selectOptions(retakeSelect, 'course-alt');
    expect(screen.getByTestId('probe-retake')).toHaveTextContent(
      'retake-course-alt',
    );
    expect(screen.getByTestId('probe-alt-retake')).toHaveTextContent(
      'retake-course-alt',
    );
    expect(screen.getByTestId('probe-other-retake')).toHaveTextContent('');

    // Unlink course-target -> '': sole remaining partner course-alt must be cleared
    await user.selectOptions(retakeSelect, '');
    expect(screen.getByTestId('probe-retake')).toHaveTextContent('');
    expect(screen.getByTestId('probe-alt-retake')).toHaveTextContent('');
  });

  it('keeps 3-course retake group intact on remaining 2 courses when one course unlinks or switches', async () => {
    const user = userEvent.setup();
    const profile = buildTestProfile();
    const sharedGroup = 'retake-shared-3';
    profile.semesters[0].courses[0].retakeGroupId = sharedGroup;
    profile.semesters[0].courses.push(
      {
        id: 'course-mid',
        name: 'Triết học Mác - Lênin (Lần 2)',
        code: 'SS1110',
        retakeGroupId: sharedGroup,
        credits: 3,
        status: 'completed',
        components: [{ id: 'm1', name: 'Cuối kỳ', weightPercent: 100, score: 6 }],
      },
      {
        id: 'course-other',
        name: 'Đại số',
        code: 'MI1141',
        credits: 4,
        status: 'completed',
        components: [{ id: 'd1', name: 'Cuối kỳ', weightPercent: 100, score: 5 }],
      },
    );
    profile.semesters[1].courses[0].retakeGroupId = sharedGroup;

    const initialWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: profile.id,
      profiles: [profile],
    };

    function ThreeCourseHarness() {
      const { activeProfile } = useWorkspaceStore();
      const sem1 = activeProfile.semesters[0];
      const sem2 = activeProfile.semesters[1];
      const target = sem2.courses.find((c) => c.id === 'course-target')!;
      const c1 = sem1.courses.find((c) => c.id === 'course-old')!;
      const c2 = sem1.courses.find((c) => c.id === 'course-mid')!;
      const other = sem1.courses.find((c) => c.id === 'course-other')!;
      return (
        <>
          <CourseCard
            semesterId="sem-2"
            course={target}
            defaultExpanded={true}
          />
          <span data-testid="t-target">{target.retakeGroupId ?? ''}</span>
          <span data-testid="t-c1">{c1.retakeGroupId ?? ''}</span>
          <span data-testid="t-c2">{c2.retakeGroupId ?? ''}</span>
          <span data-testid="t-other">{other.retakeGroupId ?? ''}</span>
        </>
      );
    }

    render(
      <WorkspaceProvider
        adapter={createMemoryAdapter()}
        initialWorkspace={initialWorkspace}
      >
        <ThreeCourseHarness />
      </WorkspaceProvider>,
    );

    const retakeSelect = screen.getByLabelText(/Học lại cho môn/i);
    await user.selectOptions(retakeSelect, '');

    expect(screen.getByTestId('t-target')).toHaveTextContent('');
    expect(screen.getByTestId('t-c1')).toHaveTextContent(sharedGroup);
    expect(screen.getByTestId('t-c2')).toHaveTextContent(sharedGroup);

    // Re-join group, then switch to course-other: c1 and c2 still remain in sharedGroup
    await user.selectOptions(retakeSelect, 'course-old');
    expect(screen.getByTestId('t-target')).toHaveTextContent(sharedGroup);

    await user.selectOptions(retakeSelect, 'course-other');
    expect(screen.getByTestId('t-target')).toHaveTextContent(
      'retake-course-other',
    );
    expect(screen.getByTestId('t-other')).toHaveTextContent(
      'retake-course-other',
    );
    expect(screen.getByTestId('t-c1')).toHaveTextContent(sharedGroup);
    expect(screen.getByTestId('t-c2')).toHaveTextContent(sharedGroup);
  });

  it('applies component weight presets cleanly', async () => {
    const user = userEvent.setup();
    const profile = buildTestProfile();

    render(<CourseCardHarness profile={profile} />);

    await user.click(screen.getByRole('button', { name: '20/30/50' }));

    expect(screen.getByLabelText(/Tỷ trọng thành phần 1/i)).toHaveValue(20);
    expect(screen.getByLabelText(/Tỷ trọng thành phần 2/i)).toHaveValue(30);
    expect(screen.getByLabelText(/Tỷ trọng thành phần 3/i)).toHaveValue(50);

    await user.click(screen.getByRole('button', { name: '100% cuối kỳ' }));
    expect(screen.getByLabelText(/Tỷ trọng thành phần 1/i)).toHaveValue(100);
    expect(
      screen.queryByLabelText(/Tỷ trọng thành phần 2/i),
    ).not.toBeInTheDocument();
  });

  it('prevents blank course/component names and >100% component weights from entering store or breaking localStorage reload', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    const adapter = new LocalStorageAdapter();
    const profile = buildTestProfile();
    const initialWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: profile.id,
      profiles: [profile],
    };

    function GuardrailHarness() {
      const { activeProfile } = useWorkspaceStore();
      const target = activeProfile.semesters[1].courses[0];
      return (
        <>
          <CourseCard
            semesterId="sem-2"
            course={target}
            defaultExpanded={true}
          />
          <span data-testid="stored-course-name">{target.name}</span>
          <span data-testid="stored-comp-name">{target.components[0].name}</span>
          <span data-testid="stored-comp-weight">{target.components[0].weightPercent}</span>
        </>
      );
    }

    render(
      <WorkspaceProvider adapter={adapter} initialWorkspace={initialWorkspace}>
        <GuardrailHarness />
      </WorkspaceProvider>,
    );

    const courseNameInput = screen.getByLabelText('Tên môn học');
    await user.clear(courseNameInput);
    await user.type(courseNameInput, '   ');
    expect(screen.getByTestId('stored-course-name')).toHaveTextContent(
      'Cấu trúc dữ liệu',
    );
    fireEvent.blur(courseNameInput);
    expect(courseNameInput).toHaveValue('Cấu trúc dữ liệu');

    const compNameInput = screen.getByLabelText('Tên thành phần 1');
    await user.clear(compNameInput);
    expect(screen.getByTestId('stored-comp-name')).toHaveTextContent('Chuyên cần');
    fireEvent.blur(compNameInput);
    expect(compNameInput).toHaveValue('Chuyên cần');

    const compWeightInput = screen.getByLabelText(/Tỷ trọng thành phần 1/i);
    expect(compWeightInput).toHaveAttribute('max', '100');
    await user.clear(compWeightInput);
    await user.type(compWeightInput, '120');
    expect(Number(screen.getByTestId('stored-comp-weight').textContent)).toBeLessThanOrEqual(
      100,
    );
    fireEvent.blur(compWeightInput);
    expect(Number((compWeightInput as HTMLInputElement).value)).toBeLessThanOrEqual(100);

    await user.clear(courseNameInput);
    await user.type(courseNameInput, '  Thuật toán  ');
    fireEvent.blur(courseNameInput);
    expect(screen.getByTestId('stored-course-name')).toHaveTextContent('Thuật toán');
    expect(courseNameInput).toHaveValue('Thuật toán');

    const reloaded = await adapter.loadWorkspace();
    expect(reloaded).not.toBeNull();
    expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).not.toBeNull();
    localStorage.clear();
  });

  it('preserves 2-decimal custom scale gpa4 values (e.g., 3.75) in the course grade badge', () => {
    const profile = buildTestProfile();
    profile.gradingScale = [
      { id: 't-a', minScore10: 8.5, letter: 'A-', gpa4: 3.75 },
      { id: 't-f', minScore10: 0, letter: 'F', gpa4: 0 },
    ];
    profile.semesters[1].courses[0] = {
      id: 'course-custom-scale',
      name: 'Hệ điều hành',
      credits: 3,
      status: 'completed',
      components: [{ id: 'c1', name: 'Cuối kỳ', weightPercent: 100, score: 9.0 }],
    };

    render(
      <CourseCardHarness
        profile={profile}
        semesterId="sem-2"
        courseId="course-custom-scale"
      />,
    );

    expect(screen.getByText('A- (3.75)')).toBeInTheDocument();
  });
});

describe('SemesterTabs & CourseList', () => {
  it('filters semesters by tab, adds a semester, and adds a course to a semester', async () => {
    const user = userEvent.setup();
    const profile = buildTestProfile();
    const initialWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: profile.id,
      profiles: [profile],
    };

    render(
      <WorkspaceProvider
        adapter={createMemoryAdapter()}
        initialWorkspace={initialWorkspace}
      >
        <SemesterTabs />
        <CourseList />
      </WorkspaceProvider>,
    );

    // Both courses visible under "Tất cả kỳ"
    expect(screen.getByText('Triết học Mác - Lênin')).toBeInTheDocument();
    expect(screen.getByText('Cấu trúc dữ liệu')).toBeInTheDocument();

    // Switch to Học kỳ 1 tab
    await user.click(screen.getByRole('tab', { name: /Học kỳ 1/i }));
    expect(screen.getByText('Triết học Mác - Lênin')).toBeInTheDocument();
    expect(screen.queryByText('Cấu trúc dữ liệu')).not.toBeInTheDocument();

    // Add a course in Học kỳ 1 (newly added course expands automatically)
    await user.click(screen.getByRole('button', { name: /\+ Thêm môn/i }));
    expect(screen.getByText('Môn học mới')).toBeInTheDocument();
    expect(screen.getByLabelText('Tên môn học')).toHaveValue('Môn học mới');

    // Rename, reorder, and delete active semester
    await user.click(screen.getByRole('button', { name: 'Đổi tên kỳ' }));
    const renameInput = screen.getByLabelText('Tên học kỳ');
    await user.clear(renameInput);
    await user.type(renameInput, 'Học kỳ 1 (Mới)');
    await user.click(screen.getByRole('button', { name: 'Lưu tên' }));
    expect(
      screen.getByRole('tab', { name: /Học kỳ 1 \(Mới\)/i }),
    ).toBeInTheDocument();

    // Move semester down then back up
    await user.click(
      screen.getByRole('button', { name: 'Di chuyển học kỳ xuống sau' }),
    );
    expect(
      screen.getByRole('button', { name: 'Di chuyển học kỳ lên trước' }),
    ).toBeEnabled();
    await user.click(
      screen.getByRole('button', { name: 'Di chuyển học kỳ lên trước' }),
    );

    // Add a new semester via + Thêm kỳ
    await user.click(screen.getByRole('button', { name: /\+ Thêm kỳ/i }));
    const semInput = screen.getByLabelText('Tên học kỳ mới');
    await user.type(semInput, 'Học kỳ hè');
    await user.click(screen.getByRole('button', { name: 'Thêm kỳ' }));

    expect(screen.getByRole('tab', { name: /Học kỳ hè/i })).toBeInTheDocument();

    // Delete active semester
    await user.click(screen.getByRole('button', { name: 'Xóa kỳ' }));
    await user.click(screen.getByRole('button', { name: 'Xác nhận xóa kỳ' }));
    expect(
      screen.queryByRole('tab', { name: /Học kỳ 1 \(Mới\)/i }),
    ).not.toBeInTheDocument();
  });

  it('shows empty state when no semesters exist and creates first semester', async () => {
    const user = userEvent.setup();
    const emptyProfile = createDefaultProfile('Hồ sơ trống');
    const initialWorkspace: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: emptyProfile.id,
      profiles: [emptyProfile],
    };

    render(
      <WorkspaceProvider
        adapter={createMemoryAdapter()}
        initialWorkspace={initialWorkspace}
      >
        <SemesterTabs />
        <CourseList />
      </WorkspaceProvider>,
    );

    expect(screen.getByText('Chưa có học kỳ nào')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /\+ Thêm học kỳ đầu tiên/i }),
    );
    expect(screen.getByRole('tab', { name: /Học kỳ 1/i })).toBeInTheDocument();
  });
});
