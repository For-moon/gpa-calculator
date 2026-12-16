import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Plus, Sparkles } from 'lucide-react';
import { computeCumulativeGpa, computeSemesterGpa } from '../engine/calculator';
import { useWorkspaceStore } from '../state/useWorkspaceStore';
import { CourseCard, type OtherCourseOption } from './CourseCard';
import '../styles/courses.css';

function formatGpa(value: number | null): string {
  return value === null ? '--' : value.toFixed(2);
}

/**
 * Displays courses filtered by the active semester tab, or an empty-state card
 * with quick starter actions when no semesters exist yet.
 */
export function CourseList() {
  const { activeProfile, activeSemesterId, actions } = useWorkspaceStore();
  const [expandedCourseIds, setExpandedCourseIds] = useState<Set<string>>(
    () => new Set(),
  );
  const prevCourseIdsRef = useRef<Set<string> | null>(null);
  const pendingExpandAddRef = useRef<boolean>(false);

  const sortedSemesters = useMemo(
    () => [...activeProfile.semesters].sort((a, b) => a.order - b.order),
    [activeProfile.semesters],
  );

  const allCourseOptions = useMemo<OtherCourseOption[]>(() => {
    const list: OtherCourseOption[] = [];
    for (const sem of sortedSemesters) {
      for (const course of sem.courses) {
        list.push({
          semesterId: sem.id,
          semesterName: sem.name,
          course,
        });
      }
    }
    return list;
  }, [sortedSemesters]);

  const cumulativeSummary = useMemo(
    () =>
      computeCumulativeGpa(
        activeProfile.semesters,
        activeProfile.gradingScale,
        activeProfile.settings,
      ),
    [activeProfile.semesters, activeProfile.gradingScale, activeProfile.settings],
  );

  useEffect(() => {
    const currentIds = new Set(allCourseOptions.map((item) => item.course.id));
    const prevIds = prevCourseIdsRef.current;

    if (prevIds && pendingExpandAddRef.current) {
      const addedIds: string[] = [];
      for (const id of currentIds) {
        if (!prevIds.has(id)) {
          addedIds.push(id);
        }
      }
      if (addedIds.length > 0) {
        setExpandedCourseIds((prev) => {
          const next = new Set(prev);
          for (const id of addedIds) {
            next.add(id);
          }
          return next;
        });
      }
      pendingExpandAddRef.current = false;
    }

    prevCourseIdsRef.current = currentIds;
  }, [allCourseOptions]);

  const handleAddCourse = (semesterId: string) => {
    pendingExpandAddRef.current = true;
    actions.addCourse(semesterId);
  };

  const toggleCourseExpanded = (courseId: string) => {
    setExpandedCourseIds((prev) => {
      const next = new Set(prev);
      if (next.has(courseId)) {
        next.delete(courseId);
      } else {
        next.add(courseId);
      }
      return next;
    });
  };

  if (sortedSemesters.length === 0) {
    return (
      <section className="card">
        <div className="empty-state-box">
          <h2 className="empty-state-title">Chưa có học kỳ nào</h2>
          <p className="muted-text">
            Hãy thêm học kỳ đầu tiên để bắt đầu nhập điểm môn học, hoặc tải bộ dữ
            liệu mẫu để xem thử cách tính GPA và giả lập điểm mục tiêu.
          </p>
          <div className="row-wrap">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => actions.addSemester('Học kỳ 1')}
            >
              <Plus size={14} aria-hidden="true" />
              <span>+ Thêm học kỳ đầu tiên</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => actions.loadSampleData()}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>Tải dữ liệu mẫu</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  const visibleSemesters =
    activeSemesterId === 'all'
      ? sortedSemesters
      : sortedSemesters.filter((sem) => sem.id === activeSemesterId);

  const displaySemesters =
    visibleSemesters.length > 0 ? visibleSemesters : sortedSemesters;

  return (
    <div className="course-list-stack">
      {displaySemesters.map((semester) => {
        const semSummary = computeSemesterGpa(
          semester,
          activeProfile.gradingScale,
          activeProfile.settings.roundingMode,
        );

        return (
          <section
            key={semester.id}
            className="card semester-section"
            aria-label={semester.name}
          >
            <div className="semester-section-header">
              <div className="semester-section-heading">
                <BookOpen size={17} aria-hidden="true" />
                <h2 className="semester-section-title">{semester.name}</h2>
                <span className="badge num">
                  {semester.courses.length} môn
                </span>
                <span className="badge badge-success num">
                  Chính thức: {formatGpa(semSummary.official.gpa4)}
                </span>
                {semSummary.projected.gpa4 !== null &&
                  (semSummary.official.gpa4 === null ||
                    Math.abs(
                      semSummary.projected.gpa4 - semSummary.official.gpa4,
                    ) > 1e-6 ||
                    semSummary.projected.countedCredits !==
                      semSummary.official.countedCredits) && (
                    <span className="badge badge-accent num">
                      Giả lập: {formatGpa(semSummary.projected.gpa4)}
                    </span>
                  )}
              </div>

              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => handleAddCourse(semester.id)}
              >
                <Plus size={14} aria-hidden="true" />
                <span>+ Thêm môn</span>
              </button>
            </div>

            {semester.courses.length === 0 ? (
              <div className="empty-state-box">
                <p className="muted-text">
                  Chưa có môn học nào trong học kỳ này.
                </p>
              </div>
            ) : (
              <div className="semester-course-stack">
                {semester.courses.map((course) => {
                  const evalResult = semSummary.evaluations[course.id];
                  let retakeStatus: 'winner' | 'superseded' | null = null;
                  if (
                    course.retakeGroupId?.trim() &&
                    evalResult?.state === 'graded' &&
                    course.status !== 'excluded'
                  ) {
                    const isCounted =
                      course.status === 'completed'
                        ? cumulativeSummary.countedOfficialIds.has(course.id)
                        : cumulativeSummary.countedProjectedIds.has(course.id);
                    retakeStatus = isCounted ? 'winner' : 'superseded';
                  }

                  return (
                    <CourseCard
                      key={course.id}
                      semesterId={semester.id}
                      course={course}
                      isExpanded={expandedCourseIds.has(course.id)}
                      onToggleExpand={() => toggleCourseExpanded(course.id)}
                      otherCourses={allCourseOptions}
                      retakeStatus={retakeStatus}
                    />
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
