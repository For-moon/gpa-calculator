import { applyRounding, normalizeFloat } from './rounding';
import type {
  Course,
  CourseEvaluation,
  GpaSummary,
  GradeScaleTier,
  ProfileSettings,
  RetakePolicy,
  RoundingMode,
  Semester,
} from './types';

const WEIGHT_SUM_TOLERANCE = 1e-6;
const COMPARE_EPSILON = 1e-9;

/**
 * Looks up the matching tier for a 10-scale score after sorting tiers descending by minScore10.
 */
export function lookupScaleTier(score10: number, scale: GradeScaleTier[]): GradeScaleTier {
  if (scale.length === 0) {
    throw new Error('Thang điểm không được rỗng.');
  }

  const sorted = [...scale].sort((a, b) => b.minScore10 - a.minScore10);
  const normalizedScore = normalizeFloat(score10);

  for (const tier of sorted) {
    if (normalizedScore + COMPARE_EPSILON >= normalizeFloat(tier.minScore10)) {
      return tier;
    }
  }

  return sorted[sorted.length - 1];
}

/**
 * Evaluates a course's component weights, weighted 10-scale score, and grading-scale classification.
 */
export function evaluateCourse(
  course: Course,
  scale: GradeScaleTier[],
  roundingMode: RoundingMode,
): CourseEvaluation {
  let rawWeightSum = 0;
  let hasInvalidWeightValue = false;
  let earnedPoints10 = 0;
  let remainingWeight = 0;
  let hasUngradedComponent = false;

  for (const component of course.components) {
    if (Number.isFinite(component.weightPercent) && component.weightPercent >= 0) {
      rawWeightSum += component.weightPercent;
    }
    if (
      !Number.isFinite(component.weightPercent) ||
      component.weightPercent < 0 ||
      component.weightPercent > 100
    ) {
      hasInvalidWeightValue = true;
    }

    if (component.score === null || !Number.isFinite(component.score)) {
      hasUngradedComponent = true;
      if (Number.isFinite(component.weightPercent) && component.weightPercent >= 0) {
        remainingWeight += component.weightPercent;
      }
    } else if (Number.isFinite(component.weightPercent) && component.weightPercent >= 0) {
      earnedPoints10 += component.score * (component.weightPercent / 100);
    }
  }

  const weightSum = normalizeFloat(rawWeightSum);
  const normalizedEarned = normalizeFloat(earnedPoints10);
  const normalizedRemaining = normalizeFloat(remainingWeight);

  if (hasInvalidWeightValue || Math.abs(rawWeightSum - 100) >= WEIGHT_SUM_TOLERANCE) {
    return {
      courseId: course.id,
      state: 'weight_invalid',
      weightSum,
      rawScore10: null,
      effectiveScore10: null,
      tier: null,
      gpa4: null,
      letter: null,
      earnedPoints10: normalizedEarned,
      remainingWeight: normalizedRemaining,
    };
  }

  if (hasUngradedComponent) {
    return {
      courseId: course.id,
      state: 'incomplete',
      weightSum,
      rawScore10: null,
      effectiveScore10: null,
      tier: null,
      gpa4: null,
      letter: null,
      earnedPoints10: normalizedEarned,
      remainingWeight: normalizedRemaining,
    };
  }

  const rawScore10 = normalizedEarned;
  const effectiveScore10 = applyRounding(rawScore10, roundingMode);
  const tier = lookupScaleTier(effectiveScore10, scale);

  return {
    courseId: course.id,
    state: 'graded',
    weightSum,
    rawScore10,
    effectiveScore10,
    tier,
    gpa4: tier.gpa4,
    letter: tier.letter,
    earnedPoints10: rawScore10,
    remainingWeight: 0,
  };
}

function isLaterAttempt(
  candidate: { semesterOrder: number; courseIndex: number },
  current: { semesterOrder: number; courseIndex: number },
): boolean {
  if (candidate.semesterOrder !== current.semesterOrder) {
    return candidate.semesterOrder > current.semesterOrder;
  }
  return candidate.courseIndex > current.courseIndex;
}

function shouldReplaceRetakeWinner<
  T extends { semesterOrder: number; courseIndex: number; evalResult: CourseEvaluation },
>(candidate: T, incumbent: T, policy: RetakePolicy): boolean {
  if (policy === 'latest') {
    return isLaterAttempt(candidate, incumbent);
  }

  const candGpa = candidate.evalResult.gpa4 ?? -1;
  const incGpa = incumbent.evalResult.gpa4 ?? -1;
  if (Math.abs(candGpa - incGpa) > COMPARE_EPSILON) {
    return candGpa > incGpa;
  }

  const candScore10 = candidate.evalResult.effectiveScore10 ?? -1;
  const incScore10 = incumbent.evalResult.effectiveScore10 ?? -1;
  if (Math.abs(candScore10 - incScore10) > COMPARE_EPSILON) {
    return candScore10 > incScore10;
  }

  return isLaterAttempt(candidate, incumbent);
}

/**
 * Deduplicates course attempts sharing a non-empty retakeGroupId according to the selected policy.
 * Courses with empty/whitespace retakeGroupId are always preserved as standalone courses.
 */
export function deduplicateRetakes<
  T extends { course: Course; semesterOrder: number; courseIndex: number; evalResult: CourseEvaluation },
>(entries: T[], policy: RetakePolicy): T[] {
  const winnersByGroup = new Map<string, T>();

  for (const entry of entries) {
    const groupId = entry.course.retakeGroupId?.trim();
    if (!groupId) {
      continue;
    }

    const incumbent = winnersByGroup.get(groupId);
    if (!incumbent || shouldReplaceRetakeWinner(entry, incumbent, policy)) {
      winnersByGroup.set(groupId, entry);
    }
  }

  return entries.filter((entry) => {
    const groupId = entry.course.retakeGroupId?.trim();
    if (!groupId) {
      return true;
    }
    return winnersByGroup.get(groupId) === entry;
  });
}

/**
 * Computes credit-weighted 4.0 and 10.0 GPAs across graded course evaluations.
 */
export function computeWeightedGpa(
  evaluations: Array<{ credits: number; evalResult: CourseEvaluation }>,
): GpaSummary {
  let countedCredits = 0;
  let courseCount = 0;
  let weightedPoints4 = 0;
  let weightedPoints10 = 0;

  for (const { credits, evalResult } of evaluations) {
    if (
      evalResult.state !== 'graded' ||
      evalResult.gpa4 === null ||
      evalResult.effectiveScore10 === null ||
      !Number.isFinite(credits) ||
      credits <= 0
    ) {
      continue;
    }

    countedCredits += credits;
    courseCount += 1;
    weightedPoints4 += credits * evalResult.gpa4;
    weightedPoints10 += credits * evalResult.effectiveScore10;
  }

  if (countedCredits <= 0) {
    return {
      gpa4: null,
      gpa10: null,
      countedCredits: 0,
      courseCount: 0,
    };
  }

  const normalizedCredits = normalizeFloat(countedCredits);

  return {
    gpa4: normalizeFloat(weightedPoints4 / countedCredits),
    gpa10: normalizeFloat(weightedPoints10 / countedCredits),
    countedCredits: normalizedCredits,
    courseCount,
  };
}

/**
 * Computes official (completed), projected (completed + graded in_progress), and non-GPA credits for one semester.
 * All eligible attempts within the semester are counted without cross-semester retake deduplication.
 */
export function computeSemesterGpa(
  semester: Semester,
  scale: GradeScaleTier[],
  roundingMode: RoundingMode,
): {
  official: GpaSummary;
  projected: GpaSummary;
  nonGpaCredits: number;
  evaluations: Record<string, CourseEvaluation>;
} {
  const evaluations: Record<string, CourseEvaluation> = {};
  const officialList: Array<{ credits: number; evalResult: CourseEvaluation }> = [];
  const projectedList: Array<{ credits: number; evalResult: CourseEvaluation }> = [];
  let nonGpaCredits = 0;

  for (const course of semester.courses) {
    const evalResult = evaluateCourse(course, scale, roundingMode);
    evaluations[course.id] = evalResult;

    if (course.status === 'excluded') {
      if (Number.isFinite(course.credits) && course.credits > 0) {
        nonGpaCredits += course.credits;
      }
      continue;
    }

    if (evalResult.state !== 'graded') {
      continue;
    }

    if (course.status === 'completed') {
      officialList.push({ credits: course.credits, evalResult });
      projectedList.push({ credits: course.credits, evalResult });
    } else if (course.status === 'in_progress') {
      projectedList.push({ credits: course.credits, evalResult });
    }
  }

  return {
    official: computeWeightedGpa(officialList),
    projected: computeWeightedGpa(projectedList),
    nonGpaCredits: normalizeFloat(nonGpaCredits),
    evaluations,
  };
}

/**
 * Computes cumulative official and projected GPAs across all semesters with retake deduplication.
 */
export function computeCumulativeGpa(
  semesters: Semester[],
  scale: GradeScaleTier[],
  settings: ProfileSettings,
): {
  official: GpaSummary;
  projected: GpaSummary;
  nonGpaCredits: number;
  countedOfficialIds: Set<string>;
  countedProjectedIds: Set<string>;
} {
  type CandidateEntry = {
    course: Course;
    semesterOrder: number;
    courseIndex: number;
    evalResult: CourseEvaluation;
  };

  const officialCandidates: CandidateEntry[] = [];
  const projectedCandidates: CandidateEntry[] = [];
  let nonGpaCredits = 0;

  for (const semester of semesters) {
    semester.courses.forEach((course, courseIndex) => {
      const evalResult = evaluateCourse(course, scale, settings.roundingMode);

      if (course.status === 'excluded') {
        if (Number.isFinite(course.credits) && course.credits > 0) {
          nonGpaCredits += course.credits;
        }
        return;
      }

      if (evalResult.state !== 'graded' || !Number.isFinite(course.credits) || course.credits <= 0) {
        return;
      }

      const entry: CandidateEntry = {
        course,
        semesterOrder: semester.order,
        courseIndex,
        evalResult,
      };

      if (course.status === 'completed') {
        officialCandidates.push(entry);
        projectedCandidates.push(entry);
      } else if (course.status === 'in_progress') {
        projectedCandidates.push(entry);
      }
    });
  }

  const dedupedOfficial = deduplicateRetakes(officialCandidates, settings.retakePolicy);
  const dedupedProjected = deduplicateRetakes(projectedCandidates, settings.retakePolicy);

  return {
    official: computeWeightedGpa(
      dedupedOfficial.map((item) => ({ credits: item.course.credits, evalResult: item.evalResult })),
    ),
    projected: computeWeightedGpa(
      dedupedProjected.map((item) => ({ credits: item.course.credits, evalResult: item.evalResult })),
    ),
    nonGpaCredits: normalizeFloat(nonGpaCredits),
    countedOfficialIds: new Set(dedupedOfficial.map((item) => item.course.id)),
    countedProjectedIds: new Set(dedupedProjected.map((item) => item.course.id)),
  };
}
