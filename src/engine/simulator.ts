import { computeWeightedGpa, deduplicateRetakes, evaluateCourse } from './calculator';
import { applyRounding, minRawScoreForThreshold, normalizeFloat } from './rounding';
import type {
  Course,
  CourseEvaluation,
  GradeScaleTier,
  Profile,
  ReverseTargetRow,
  RoundingMode,
  Semester,
  TargetGpaInput,
  TargetGpaResult,
} from './types';

const COMPARE_EPSILON = 1e-9;
const MIN_STEP_ABOVE_BREAKPOINT = 1e-6;

type EvaluatedEntry = {
  course: Course;
  semesterOrder: number;
  courseIndex: number;
  evalResult: CourseEvaluation;
};

type MatchedRetakePair = {
  oldCredits: number;
  oldGpa4: number;
  newCredits: number;
};

function sortScaleDescending(scale: GradeScaleTier[]): GradeScaleTier[] {
  return [...scale].sort((a, b) => {
    if (Math.abs(b.minScore10 - a.minScore10) > COMPARE_EPSILON) {
      return b.minScore10 - a.minScore10;
    }
    return b.gpa4 - a.gpa4;
  });
}

function getMaxScaleGpa4(scale: GradeScaleTier[]): number | null {
  if (scale.length === 0) {
    return null;
  }

  let maxGpa4 = -Infinity;
  for (const tier of scale) {
    if (!Number.isFinite(tier.gpa4) || tier.gpa4 < 0) {
      return null;
    }
    if (tier.gpa4 > maxGpa4) {
      maxGpa4 = tier.gpa4;
    }
  }

  return Number.isFinite(maxGpa4) && maxGpa4 >= 0 ? normalizeFloat(maxGpa4) : null;
}

function findMinEquivalentTier(
  requiredGpa4: number,
  scale: GradeScaleTier[],
): GradeScaleTier | null {
  const normalizedRequired = normalizeFloat(requiredGpa4);
  const candidates = scale
    .filter((tier) => normalizeFloat(tier.gpa4) + COMPARE_EPSILON >= normalizedRequired)
    .sort((a, b) => {
      if (Math.abs(a.gpa4 - b.gpa4) > COMPARE_EPSILON) {
        return a.gpa4 - b.gpa4;
      }
      return a.minScore10 - b.minScore10;
    });

  return candidates[0] ?? null;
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

function deduplicateIncompleteEntries(entries: EvaluatedEntry[]): EvaluatedEntry[] {
  const latestByGroup = new Map<string, EvaluatedEntry>();

  for (const entry of entries) {
    const groupId = entry.course.retakeGroupId?.trim();
    if (!groupId) {
      continue;
    }
    const incumbent = latestByGroup.get(groupId);
    if (!incumbent || isLaterAttempt(entry, incumbent)) {
      latestByGroup.set(groupId, entry);
    }
  }

  return entries.filter((entry) => {
    const groupId = entry.course.retakeGroupId?.trim();
    if (!groupId) {
      return true;
    }
    return latestByGroup.get(groupId) === entry;
  });
}

/**
 * Computes the required average score on remaining ungraded components for each tier in the grading scale.
 */
export function computeCourseReverseTargets(
  evaluation: CourseEvaluation,
  scale: GradeScaleTier[],
  roundingMode: RoundingMode,
): ReverseTargetRow[] {
  if (
    evaluation.state !== 'incomplete' ||
    !Number.isFinite(evaluation.remainingWeight) ||
    evaluation.remainingWeight <= 0 ||
    !Number.isFinite(evaluation.earnedPoints10) ||
    scale.length === 0
  ) {
    return [];
  }

  const sortedTiers = sortScaleDescending(scale);
  const remainingFactor = evaluation.remainingWeight / 100;
  const currentRoundedScore = applyRounding(evaluation.earnedPoints10, roundingMode);
  const maxPossibleRoundedScore = applyRounding(
    normalizeFloat(evaluation.earnedPoints10 + 10 * remainingFactor),
    roundingMode,
  );

  return sortedTiers.map((tier) => {
    const normalizedMinScore = normalizeFloat(tier.minScore10);
    const thresholdRaw = minRawScoreForThreshold(tier.minScore10, roundingMode);
    const rawRequired = normalizeFloat(
      (thresholdRaw - evaluation.earnedPoints10) / remainingFactor,
    );

    if (
      currentRoundedScore + COMPARE_EPSILON >= normalizedMinScore ||
      rawRequired <= 0
    ) {
      return {
        tier,
        requiredScore: 0,
        rawRequired,
        status: 'guaranteed',
      };
    }

    let candidate = normalizeFloat(Math.ceil((rawRequired - COMPARE_EPSILON) * 100) / 100);

    while (
      candidate <= 10 &&
      applyRounding(
        normalizeFloat(evaluation.earnedPoints10 + candidate * remainingFactor),
        roundingMode,
      ) +
        COMPARE_EPSILON <
        normalizedMinScore
    ) {
      candidate = normalizeFloat(candidate + 0.01);
    }

    if (
      candidate > 10 ||
      maxPossibleRoundedScore + COMPARE_EPSILON < normalizedMinScore
    ) {
      return {
        tier,
        requiredScore: null,
        rawRequired,
        status: 'impossible',
      };
    }

    if (candidate <= 0) {
      return {
        tier,
        requiredScore: 0,
        rawRequired,
        status: 'guaranteed',
      };
    }

    return {
      tier,
      requiredScore: candidate,
      rawRequired,
      status: 'achievable',
    };
  });
}

function makeTargetResult(
  status: TargetGpaResult['status'],
  baselineGpa4: number | null,
  baselineCredits: number,
  remainingCredits: number,
  extra: Partial<Pick<TargetGpaResult, 'requiredGpa4' | 'minEquivalentTier' | 'maxAchievableGpa4'>> = {},
): TargetGpaResult {
  return {
    status,
    requiredGpa4: null,
    minEquivalentTier: null,
    maxAchievableGpa4: null,
    baselineGpa4,
    baselineCredits,
    remainingCredits,
    ...extra,
  };
}

function solveLinearTarget(
  effectiveBaseCredits: number,
  effectiveBasePoints4: number,
  effectiveRemCredits: number,
  maxScaleGpa4: number,
  normalizedTarget: number,
  scale: GradeScaleTier[],
  baselineGpa4: number | null,
  baselineCredits: number,
  remainingCredits: number,
): TargetGpaResult {
  const totalCredits = effectiveBaseCredits + effectiveRemCredits;
  const f0 = normalizeFloat(effectiveBasePoints4 / totalCredits);
  const maxAchievableGpa4 = normalizeFloat(
    (effectiveBasePoints4 + effectiveRemCredits * maxScaleGpa4) / totalCredits,
  );

  if (f0 + COMPARE_EPSILON >= normalizedTarget) {
    return makeTargetResult('already_met', baselineGpa4, baselineCredits, remainingCredits, {
      requiredGpa4: 0,
      maxAchievableGpa4,
    });
  }

  if (maxAchievableGpa4 + COMPARE_EPSILON < normalizedTarget) {
    return makeTargetResult('impossible', baselineGpa4, baselineCredits, remainingCredits, {
      maxAchievableGpa4,
    });
  }

  const rawRequiredGpa4 =
    (normalizedTarget * totalCredits - effectiveBasePoints4) / effectiveRemCredits;
  const requiredGpa4 = normalizeFloat(
    Math.min(maxScaleGpa4, Math.max(0, rawRequiredGpa4)),
  );

  if (requiredGpa4 <= 0) {
    return makeTargetResult('already_met', baselineGpa4, baselineCredits, remainingCredits, {
      requiredGpa4: 0,
      maxAchievableGpa4,
    });
  }

  return makeTargetResult('achievable', baselineGpa4, baselineCredits, remainingCredits, {
    requiredGpa4,
    minEquivalentTier: findMinEquivalentTier(requiredGpa4, scale),
    maxAchievableGpa4,
  });
}

function evaluatePiecewiseAtZero(
  fixedCredits: number,
  fixedPoints4: number,
  newCredits: number,
  matchedPairs: MatchedRetakePair[],
): number {
  let numerator = fixedPoints4;
  let denominator = fixedCredits + newCredits;

  for (const pair of matchedPairs) {
    numerator += pair.oldCredits * pair.oldGpa4;
    denominator += pair.oldCredits;
  }

  return denominator > 0 ? numerator / denominator : 0;
}

function buildSortedBreakpoints(
  matchedPairs: MatchedRetakePair[],
  maxScaleGpa4: number,
): number[] {
  const rawPoints = [0, maxScaleGpa4];
  for (const pair of matchedPairs) {
    const normalizedOld = normalizeFloat(pair.oldGpa4);
    if (
      normalizedOld > COMPARE_EPSILON &&
      normalizedOld < maxScaleGpa4 - COMPARE_EPSILON
    ) {
      rawPoints.push(normalizedOld);
    }
  }

  rawPoints.sort((a, b) => a - b);
  const uniquePoints: number[] = [];
  for (const pt of rawPoints) {
    if (
      uniquePoints.length === 0 ||
      pt - uniquePoints[uniquePoints.length - 1] > COMPARE_EPSILON
    ) {
      uniquePoints.push(pt);
    }
  }
  return uniquePoints;
}

function solvePiecewiseHighestTarget(
  fixedCredits: number,
  fixedPoints4: number,
  newCredits: number,
  matchedPairs: MatchedRetakePair[],
  maxScaleGpa4: number,
  normalizedTarget: number,
  scale: GradeScaleTier[],
  baselineGpa4: number | null,
  baselineCredits: number,
  remainingCredits: number,
): TargetGpaResult {
  const f0 = evaluatePiecewiseAtZero(
    fixedCredits,
    fixedPoints4,
    newCredits,
    matchedPairs,
  );
  let maxAchievable = f0;
  let foundRequiredGpa4: number | null = null;

  const breakpoints = buildSortedBreakpoints(matchedPairs, maxScaleGpa4);

  for (let i = 0; i < breakpoints.length - 1; i += 1) {
    const left = breakpoints[i];
    const right = breakpoints[i + 1];

    let numeratorFixed = fixedPoints4;
    let activeRemCredits = newCredits;
    let denominator = fixedCredits + newCredits;

    for (const pair of matchedPairs) {
      if (normalizeFloat(pair.oldGpa4) <= left + COMPARE_EPSILON) {
        activeRemCredits += pair.newCredits;
        denominator += pair.newCredits;
      } else {
        numeratorFixed += pair.oldCredits * pair.oldGpa4;
        denominator += pair.oldCredits;
      }
    }

    const fLeftLimit =
      denominator > 0 ? (numeratorFixed + activeRemCredits * left) / denominator : 0;
    const fRight =
      denominator > 0 ? (numeratorFixed + activeRemCredits * right) / denominator : 0;

    if (fRight > maxAchievable) {
      maxAchievable = fRight;
    }

    if (foundRequiredGpa4 === null && f0 + COMPARE_EPSILON < normalizedTarget) {
      if (fLeftLimit + COMPARE_EPSILON >= normalizedTarget) {
        const bump = Math.min((right - left) / 2, MIN_STEP_ABOVE_BREAKPOINT);
        foundRequiredGpa4 = Math.min(right, left + bump);
      } else if (fRight + COMPARE_EPSILON >= normalizedTarget && activeRemCredits > 0) {
        const rawRoot =
          (normalizedTarget * denominator - numeratorFixed) / activeRemCredits;
        if (rawRoot <= left + COMPARE_EPSILON) {
          const bump = Math.min((right - left) / 2, MIN_STEP_ABOVE_BREAKPOINT);
          foundRequiredGpa4 = Math.min(right, left + bump);
        } else {
          foundRequiredGpa4 = Math.min(right, rawRoot);
        }
      }
    }
  }

  const maxAchievableGpa4 = normalizeFloat(maxAchievable);

  if (f0 + COMPARE_EPSILON >= normalizedTarget) {
    return makeTargetResult('already_met', baselineGpa4, baselineCredits, remainingCredits, {
      requiredGpa4: 0,
      maxAchievableGpa4,
    });
  }

  if (foundRequiredGpa4 === null) {
    return makeTargetResult('impossible', baselineGpa4, baselineCredits, remainingCredits, {
      maxAchievableGpa4,
    });
  }

  const requiredGpa4 = normalizeFloat(
    Math.min(maxScaleGpa4, Math.max(0, foundRequiredGpa4)),
  );

  return makeTargetResult('achievable', baselineGpa4, baselineCredits, remainingCredits, {
    requiredGpa4,
    minEquivalentTier: findMinEquivalentTier(requiredGpa4, scale),
    maxAchievableGpa4,
  });
}

function collectEvaluatedEntries(
  semesters: Semester[],
  profile: Profile,
  includeInProgressInBaseline: boolean,
): { baselineCandidates: EvaluatedEntry[]; incompleteEntries: EvaluatedEntry[] } {
  const baselineCandidates: EvaluatedEntry[] = [];
  const incompleteEntries: EvaluatedEntry[] = [];

  for (const semester of semesters) {
    semester.courses.forEach((course, courseIndex) => {
      if (
        course.status === 'excluded' ||
        !Number.isFinite(course.credits) ||
        course.credits <= 0
      ) {
        return;
      }

      const evalResult = evaluateCourse(
        course,
        profile.gradingScale,
        profile.settings.roundingMode,
      );

      if (evalResult.state === 'graded' && evalResult.gpa4 !== null) {
        const includeInBaseline =
          course.status === 'completed' ||
          (includeInProgressInBaseline && course.status === 'in_progress');
        if (includeInBaseline) {
          baselineCandidates.push({
            course,
            semesterOrder: semester.order,
            courseIndex,
            evalResult,
          });
        }
        return;
      }

      if (course.status === 'in_progress' && evalResult.state === 'incomplete') {
        incompleteEntries.push({
          course,
          semesterOrder: semester.order,
          courseIndex,
          evalResult,
        });
      }
    });
  }

  return { baselineCandidates, incompleteEntries };
}

/**
 * Solves the required average 4.0 GPA across remaining or custom credits to reach a cumulative or semester target GPA.
 */
export function solveTargetGpa(
  profile: Profile,
  input: TargetGpaInput,
): TargetGpaResult {
  const maxScaleGpa4 = getMaxScaleGpa4(profile.gradingScale);
  if (maxScaleGpa4 === null) {
    return makeTargetResult('invalid_target', null, 0, 0);
  }

  let targetSemesters: Semester[];
  if (input.scope === 'semester') {
    const foundSemester = input.semesterId
      ? profile.semesters.find((semester) => semester.id === input.semesterId)
      : undefined;
    if (!foundSemester) {
      return makeTargetResult('invalid_target', null, 0, 0);
    }
    targetSemesters = [foundSemester];
  } else {
    targetSemesters = profile.semesters;
  }

  const useOfficialBaselineOnly =
    input.scope === 'cumulative' &&
    input.remainingMode === 'custom_credits' &&
    input.customBaseline === 'official';

  const { baselineCandidates, incompleteEntries } = collectEvaluatedEntries(
    targetSemesters,
    profile,
    !useOfficialBaselineOnly,
  );

  const baselineEntries =
    input.scope === 'cumulative'
      ? deduplicateRetakes(baselineCandidates, profile.settings.retakePolicy)
      : baselineCandidates;

  const baselineSummary = computeWeightedGpa(
    baselineEntries.map((entry) => ({
      credits: entry.course.credits,
      evalResult: entry.evalResult,
    })),
  );
  const baselineGpa4 = baselineSummary.gpa4;
  const baselineCredits = baselineSummary.countedCredits;
  const baselinePoints4 = baselineEntries.reduce(
    (sum, entry) => sum + entry.course.credits * (entry.evalResult.gpa4 ?? 0),
    0,
  );

  // For cumulative + incomplete_courses, deduplicate incomplete retakes and match against baseline before computing remainingCredits
  const baselineByGroup = new Map<string, EvaluatedEntry>();
  const matchedIncompleteByGroup = new Map<string, EvaluatedEntry>();
  let newCredits = 0;

  if (input.scope === 'cumulative' && input.remainingMode === 'incomplete_courses') {
    for (const entry of baselineEntries) {
      const groupId = entry.course.retakeGroupId?.trim();
      if (groupId) {
        baselineByGroup.set(groupId, entry);
      }
    }

    const dedupedIncomplete = deduplicateIncompleteEntries(incompleteEntries);
    for (const entry of dedupedIncomplete) {
      const groupId = entry.course.retakeGroupId?.trim();
      const oldEntry = groupId ? baselineByGroup.get(groupId) : undefined;
      if (groupId && oldEntry) {
        if (
          profile.settings.retakePolicy !== 'latest' ||
          isLaterAttempt(entry, oldEntry)
        ) {
          matchedIncompleteByGroup.set(groupId, entry);
        }
      } else {
        newCredits += entry.course.credits;
      }
    }
  }

  let matchedNewCredits = 0;
  for (const entry of matchedIncompleteByGroup.values()) {
    matchedNewCredits += entry.course.credits;
  }

  const remainingCredits =
    input.remainingMode === 'custom_credits'
      ? input.customCredits !== undefined &&
        Number.isFinite(input.customCredits) &&
        input.customCredits > 0
        ? normalizeFloat(input.customCredits)
        : 0
      : input.scope === 'cumulative'
        ? normalizeFloat(newCredits + matchedNewCredits)
        : normalizeFloat(
            incompleteEntries.reduce((sum, entry) => sum + entry.course.credits, 0),
          );

  if (
    !Number.isFinite(input.targetGpa4) ||
    input.targetGpa4 < 0 ||
    input.targetGpa4 > maxScaleGpa4 + COMPARE_EPSILON
  ) {
    return makeTargetResult(
      'invalid_target',
      baselineGpa4,
      baselineCredits,
      remainingCredits,
    );
  }

  if (remainingCredits <= 0) {
    return makeTargetResult(
      'no_remaining_credits',
      baselineGpa4,
      baselineCredits,
      0,
    );
  }

  const normalizedTarget = normalizeFloat(Math.min(maxScaleGpa4, input.targetGpa4));

  if (input.scope === 'semester' || input.remainingMode === 'custom_credits') {
    return solveLinearTarget(
      baselineCredits,
      baselinePoints4,
      remainingCredits,
      maxScaleGpa4,
      normalizedTarget,
      profile.gradingScale,
      baselineGpa4,
      baselineCredits,
      remainingCredits,
    );
  }

  if (matchedIncompleteByGroup.size === 0) {
    return solveLinearTarget(
      baselineCredits,
      baselinePoints4,
      remainingCredits,
      maxScaleGpa4,
      normalizedTarget,
      profile.gradingScale,
      baselineGpa4,
      baselineCredits,
      remainingCredits,
    );
  }

  const matchedPairs: MatchedRetakePair[] = [];
  for (const [groupId, newEntry] of matchedIncompleteByGroup) {
    const oldEntry = baselineByGroup.get(groupId)!;
    matchedPairs.push({
      oldCredits: oldEntry.course.credits,
      oldGpa4: oldEntry.evalResult.gpa4 ?? 0,
      newCredits: newEntry.course.credits,
    });
  }

  let fixedCredits = 0;
  let fixedPoints4 = 0;
  for (const entry of baselineEntries) {
    const groupId = entry.course.retakeGroupId?.trim();
    if (!groupId || !matchedIncompleteByGroup.has(groupId)) {
      fixedCredits += entry.course.credits;
      fixedPoints4 += entry.course.credits * (entry.evalResult.gpa4 ?? 0);
    }
  }

  if (profile.settings.retakePolicy === 'latest') {
    return solveLinearTarget(
      fixedCredits,
      fixedPoints4,
      remainingCredits,
      maxScaleGpa4,
      normalizedTarget,
      profile.gradingScale,
      baselineGpa4,
      baselineCredits,
      remainingCredits,
    );
  }

  return solvePiecewiseHighestTarget(
    fixedCredits,
    fixedPoints4,
    newCredits,
    matchedPairs,
    maxScaleGpa4,
    normalizedTarget,
    profile.gradingScale,
    baselineGpa4,
    baselineCredits,
    remainingCredits,
  );
}
