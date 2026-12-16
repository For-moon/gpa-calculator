import { describe, expect, it } from 'vitest';
import { evaluateCourse } from './calculator';
import {
  createDefaultProfile,
  createSampleSemesters,
  DEFAULT_SCALE_VN_A_PLUS,
  DEFAULT_SCALE_VN_STANDARD,
} from './presets';
import { applyRounding } from './rounding';
import { computeCourseReverseTargets, solveTargetGpa } from './simulator';
import type { Course, CourseEvaluation, GradeScaleTier, Profile, Semester } from './types';

function makeCourse(overrides: Partial<Course> & Pick<Course, 'id'>): Course {
  return {
    name: `Môn ${overrides.id}`,
    credits: 3,
    status: 'completed',
    components: [
      { id: `${overrides.id}-c1`, name: 'Chuyên cần', weightPercent: 10, score: 8 },
      { id: `${overrides.id}-c2`, name: 'Giữa kỳ', weightPercent: 30, score: 8 },
      { id: `${overrides.id}-c3`, name: 'Cuối kỳ', weightPercent: 60, score: 8 },
    ],
    ...overrides,
  };
}

function makeProfile(
  semesters: Semester[],
  overrides: Partial<Profile> = {},
): Profile {
  const base = createDefaultProfile('Kiểm thử');
  return {
    ...base,
    semesters,
    ...overrides,
  };
}

describe('computeCourseReverseTargets', () => {
  it('computes exact 2-decimal ceiling with post-rounding verification across rounding modes', () => {
    const course = makeCourse({
      id: 'ctdl',
      status: 'in_progress',
      components: [
        { id: '1', name: 'CC', weightPercent: 10, score: 9.0 },
        { id: '2', name: 'GK', weightPercent: 30, score: 7.5 },
        { id: '3', name: 'CK', weightPercent: 60, score: null },
      ],
    });

    const evalOneDec = evaluateCourse(course, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    const rowsOneDec = computeCourseReverseTargets(
      evalOneDec,
      DEFAULT_SCALE_VN_STANDARD,
      '1_decimal',
    );

    const tierAOneDec = rowsOneDec.find((r) => r.tier.letter === 'A');
    expect(tierAOneDec).toBeDefined();
    expect(tierAOneDec?.status).toBe('achievable');
    expect(tierAOneDec?.rawRequired).toBeCloseTo((8.45 - 3.15) / 0.6, 6);
    expect(tierAOneDec?.requiredScore).toBe(8.84);
    expect(applyRounding(3.15 + 8.84 * 0.6, '1_decimal')).toBeGreaterThanOrEqual(8.5);
    expect(applyRounding(3.15 + 8.83 * 0.6, '1_decimal')).toBeLessThan(8.5);

    const evalTwoDec = evaluateCourse(course, DEFAULT_SCALE_VN_STANDARD, '2_decimals');
    const rowsTwoDec = computeCourseReverseTargets(
      evalTwoDec,
      DEFAULT_SCALE_VN_STANDARD,
      '2_decimals',
    );
    const tierATwoDec = rowsTwoDec.find((r) => r.tier.letter === 'A');
    expect(tierATwoDec?.status).toBe('achievable');
    expect(tierATwoDec?.requiredScore).toBe(8.91);
    expect(applyRounding(3.15 + 8.91 * 0.6, '2_decimals')).toBeGreaterThanOrEqual(8.5);

    const evalNone = evaluateCourse(course, DEFAULT_SCALE_VN_STANDARD, 'none');
    const rowsNone = computeCourseReverseTargets(evalNone, DEFAULT_SCALE_VN_STANDARD, 'none');
    const tierANone = rowsNone.find((r) => r.tier.letter === 'A');
    expect(tierANone?.status).toBe('achievable');
    expect(tierANone?.rawRequired).toBeCloseTo((8.5 - 3.15) / 0.6, 6);
    expect(tierANone?.requiredScore).toBe(8.92);
    expect(applyRounding(3.15 + 8.92 * 0.6, 'none')).toBeGreaterThanOrEqual(8.5);
  });

  it('classifies guaranteed (<= 0) and impossible (> 10) tiers accurately', () => {
    const highEarnedCourse = makeCourse({
      id: 'high-earned',
      status: 'in_progress',
      components: [
        { id: '1', name: 'CC', weightPercent: 20, score: 10 },
        { id: '2', name: 'GK', weightPercent: 30, score: 10 },
        { id: '3', name: 'CK', weightPercent: 50, score: null },
      ],
    });
    const highEval = evaluateCourse(highEarnedCourse, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    const highRows = computeCourseReverseTargets(
      highEval,
      DEFAULT_SCALE_VN_STANDARD,
      '1_decimal',
    );

    const tierC = highRows.find((r) => r.tier.letter === 'C'); // minScore10=5.5 -> raw=5.45, earned=5.0 -> 0.90
    const tierDPlus = highRows.find((r) => r.tier.letter === 'D+'); // minScore10=5.0 -> raw=4.95 <= 5.0 -> guaranteed!
    const tierF = highRows.find((r) => r.tier.letter === 'F');

    expect(tierC).toMatchObject({ status: 'achievable', requiredScore: 0.9 });
    expect(tierDPlus).toMatchObject({ status: 'guaranteed', requiredScore: 0 });
    expect(tierF).toMatchObject({ status: 'guaranteed', requiredScore: 0 });

    const lowEarnedCourse = makeCourse({
      id: 'low-earned',
      status: 'in_progress',
      components: [
        { id: '1', name: 'CC', weightPercent: 40, score: 5.0 },
        { id: '2', name: 'CK', weightPercent: 60, score: null },
      ],
    });
    const lowEval = evaluateCourse(lowEarnedCourse, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    const lowRows = computeCourseReverseTargets(
      lowEval,
      DEFAULT_SCALE_VN_STANDARD,
      '1_decimal',
    );
    const impossibleA = lowRows.find((r) => r.tier.letter === 'A');
    expect(impossibleA?.status).toBe('impossible');
    expect(impossibleA?.requiredScore).toBeNull();
    expect(impossibleA?.rawRequired).toBeGreaterThan(10);
  });

  it('handles guaranteed via rounding (3.95 earned -> 4.0) and tiny achievable requirement (0.01)', () => {
    const nearPass: Course = makeCourse({
      id: 'near-pass',
      status: 'in_progress',
      components: [
        { id: '1', name: 'GK', weightPercent: 40, score: 9.8725 }, // earned = 3.949
        { id: '2', name: 'CK', weightPercent: 60, score: null },
      ],
    });
    const evalNear = evaluateCourse(nearPass, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    const rowsNear = computeCourseReverseTargets(
      evalNear,
      DEFAULT_SCALE_VN_STANDARD,
      '1_decimal',
    );
    const tierD = rowsNear.find((r) => r.tier.letter === 'D'); // min=4.0, raw=3.95, earned=3.949
    expect(tierD?.status).toBe('achievable');
    expect(tierD?.requiredScore).toBe(0.01);

    const alreadyRoundedPass: Course = makeCourse({
      id: 'rounded-pass',
      status: 'in_progress',
      components: [
        { id: '1', name: 'GK', weightPercent: 40, score: 9.9 }, // earned = 3.96 -> rounds to 4.0
        { id: '2', name: 'CK', weightPercent: 60, score: null },
      ],
    });
    const evalRounded = evaluateCourse(
      alreadyRoundedPass,
      DEFAULT_SCALE_VN_STANDARD,
      '1_decimal',
    );
    const rowsRounded = computeCourseReverseTargets(
      evalRounded,
      DEFAULT_SCALE_VN_STANDARD,
      '1_decimal',
    );
    const tierDRounded = rowsRounded.find((r) => r.tier.letter === 'D');
    expect(tierDRounded).toMatchObject({ status: 'guaranteed', requiredScore: 0 });
  });

  it('handles exact 10.0 boundary vs just-above-10 impossible and preserves descending tier order', () => {
    const exactTenCourse = makeCourse({
      id: 'exact-10',
      status: 'in_progress',
      components: [
        { id: '1', name: 'GK', weightPercent: 40, score: 6.125 }, // earned = 2.45
        { id: '2', name: 'CK', weightPercent: 60, score: null },
      ],
    });
    const evalExact = evaluateCourse(exactTenCourse, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    const shuffledScale: GradeScaleTier[] = [...DEFAULT_SCALE_VN_STANDARD].reverse();
    const rowsExact = computeCourseReverseTargets(evalExact, shuffledScale, '1_decimal');

    expect(rowsExact.map((r) => r.tier.letter)).toEqual(['A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F']);
    expect(rowsExact[0]).toMatchObject({ status: 'achievable', requiredScore: 10 });

    const overTenCourse = makeCourse({
      id: 'over-10',
      status: 'in_progress',
      components: [
        { id: '1', name: 'GK', weightPercent: 40, score: 6.1 }, // earned = 2.44 -> 2.44+6=8.44 < 8.45
        { id: '2', name: 'CK', weightPercent: 60, score: null },
      ],
    });
    const evalOver = evaluateCourse(overTenCourse, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    const rowsOver = computeCourseReverseTargets(
      evalOver,
      DEFAULT_SCALE_VN_STANDARD,
      '1_decimal',
    );
    expect(rowsOver[0]).toMatchObject({ status: 'impossible', requiredScore: null });
  });

  it('combines multiple ungraded components and returns [] for invalid, graded, or zero-remaining-weight evaluations', () => {
    const multiUngraded = makeCourse({
      id: 'multi',
      status: 'in_progress',
      components: [
        { id: '1', name: 'CC', weightPercent: 10, score: 9.0 }, // 0.9
        { id: '2', name: 'GK', weightPercent: 30, score: null },
        { id: '3', name: 'CK', weightPercent: 60, score: null },
      ],
    });
    const evalMulti = evaluateCourse(multiUngraded, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    const rowsMulti = computeCourseReverseTargets(
      evalMulti,
      DEFAULT_SCALE_VN_STANDARD,
      '1_decimal',
    );
    const tierA = rowsMulti.find((r) => r.tier.letter === 'A');
    // (8.45 - 0.9) / 0.9 = 8.3888... -> 8.39
    expect(tierA).toMatchObject({ status: 'achievable', requiredScore: 8.39 });

    const invalidCourse = makeCourse({
      id: 'invalid',
      components: [{ id: '1', name: 'CK', weightPercent: 90, score: null }],
    });
    const gradedCourse = makeCourse({
      id: 'graded',
      components: [{ id: '1', name: 'CK', weightPercent: 100, score: 8 }],
    });
    const zeroRemainingEval: CourseEvaluation = {
      courseId: 'zero-rem',
      state: 'incomplete',
      weightSum: 100,
      rawScore10: null,
      effectiveScore10: null,
      tier: null,
      gpa4: null,
      letter: null,
      earnedPoints10: 8,
      remainingWeight: 0,
    };

    expect(
      computeCourseReverseTargets(
        evaluateCourse(invalidCourse, DEFAULT_SCALE_VN_STANDARD, '1_decimal'),
        DEFAULT_SCALE_VN_STANDARD,
        '1_decimal',
      ),
    ).toEqual([]);
    expect(
      computeCourseReverseTargets(
        evaluateCourse(gradedCourse, DEFAULT_SCALE_VN_STANDARD, '1_decimal'),
        DEFAULT_SCALE_VN_STANDARD,
        '1_decimal',
      ),
    ).toEqual([]);
    expect(
      computeCourseReverseTargets(zeroRemainingEval, DEFAULT_SCALE_VN_STANDARD, '1_decimal'),
    ).toEqual([]);
    expect(
      computeCourseReverseTargets(evalMulti, [], '1_decimal'),
    ).toEqual([]);
  });
});

describe('solveTargetGpa', () => {
  it('returns invalid_target for out-of-range targets, empty scale, or missing semesterId', () => {
    const sem: Semester = {
      id: 's1',
      name: 'HK1',
      order: 0,
      courses: [
        makeCourse({
          id: 'c1',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
        }),
      ],
    };
    const profile = makeProfile([sem]);

    expect(
      solveTargetGpa(profile, {
        scope: 'cumulative',
        targetGpa4: -0.1,
        remainingMode: 'incomplete_courses',
      }).status,
    ).toBe('invalid_target');

    expect(
      solveTargetGpa(profile, {
        scope: 'cumulative',
        targetGpa4: 4.1,
        remainingMode: 'incomplete_courses',
      }).status,
    ).toBe('invalid_target');

    expect(
      solveTargetGpa(profile, {
        scope: 'cumulative',
        targetGpa4: Number.NaN,
        remainingMode: 'incomplete_courses',
      }).status,
    ).toBe('invalid_target');

    expect(
      solveTargetGpa(profile, {
        scope: 'semester',
        semesterId: 'unknown',
        targetGpa4: 3.0,
        remainingMode: 'incomplete_courses',
      }).status,
    ).toBe('invalid_target');

    expect(
      solveTargetGpa(makeProfile([sem], { gradingScale: [] }), {
        scope: 'cumulative',
        targetGpa4: 3.0,
        remainingMode: 'incomplete_courses',
      }).status,
    ).toBe('invalid_target');
  });

  it('returns no_remaining_credits when no incomplete courses or non-positive customCredits exist', () => {
    const sem: Semester = {
      id: 's1',
      name: 'HK1',
      order: 0,
      courses: [
        makeCourse({
          id: 'c1',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 8.5 }], // 4.0
        }),
        makeCourse({
          id: 'c2-invalid-weight',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 80, score: null }],
        }),
      ],
    };
    const profile = makeProfile([sem]);

    const noInc = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 3.5,
      remainingMode: 'incomplete_courses',
    });
    expect(noInc).toEqual({
      status: 'no_remaining_credits',
      requiredGpa4: null,
      minEquivalentTier: null,
      maxAchievableGpa4: null,
      baselineGpa4: 4.0,
      baselineCredits: 3,
      remainingCredits: 0,
    });

    const zeroCustom = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 3.5,
      remainingMode: 'custom_credits',
      customCredits: 0,
    });
    expect(zeroCustom.status).toBe('no_remaining_credits');
    expect(zeroCustom.remainingCredits).toBe(0);
  });

  it('uses graded in_progress courses as baseline in semester scope and keeps all semester attempts', () => {
    const sem: Semester = {
      id: 's-cur',
      name: 'HK2',
      order: 1,
      courses: [
        makeCourse({
          id: 'ip-1',
          retakeGroupId: 'grp-same-sem',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 8.5 }], // A = 4.0
        }),
        makeCourse({
          id: 'ip-2',
          retakeGroupId: 'grp-same-sem',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // B = 3.0
        }),
        makeCourse({
          id: 'ip-3-incomplete',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
        }),
        makeCourse({
          id: 'excluded-course',
          credits: 2,
          status: 'excluded',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 4.0 }],
        }),
        makeCourse({
          id: 'bad-weights',
          credits: 4,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 50, score: null }],
        }),
      ],
    };
    const profile = makeProfile([sem]);

    // Baseline = ip-1 (3 TC * 4.0) + ip-2 (3 TC * 3.0) = 21 / 6 = 3.5
    // Target 3.6 across 9 TC -> (3.6 * 9 - 21) / 3 = (32.4 - 21) / 3 = 3.8 -> min tier A (4.0)
    const res = solveTargetGpa(profile, {
      scope: 'semester',
      semesterId: 's-cur',
      targetGpa4: 3.6,
      remainingMode: 'incomplete_courses',
    });

    expect(res.status).toBe('achievable');
    expect(res.baselineCredits).toBe(6);
    expect(res.baselineGpa4).toBe(3.5);
    expect(res.remainingCredits).toBe(3);
    expect(res.requiredGpa4).toBe(3.8);
    expect(res.minEquivalentTier?.letter).toBe('A');
    expect(res.maxAchievableGpa4).toBeCloseTo((21 + 12) / 9, 6);
  });

  it('includes graded in_progress courses in cumulative incomplete_courses baseline and respects official vs projected in custom_credits', () => {
    const sem1: Semester = {
      id: 's1',
      name: 'HK1',
      order: 0,
      courses: [
        makeCourse({
          id: 'done-1',
          credits: 4,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // B = 3.0 -> 12
        }),
      ],
    };
    const sem2: Semester = {
      id: 's2',
      name: 'HK2',
      order: 1,
      courses: [
        makeCourse({
          id: 'ip-graded',
          credits: 2,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 9.0 }], // A = 4.0 -> 8
        }),
        makeCourse({
          id: 'ip-incomplete',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
        }),
      ],
    };
    const profile = makeProfile([sem1, sem2], {
      gradingScale: DEFAULT_SCALE_VN_A_PLUS,
    });

    // Incomplete mode: base = done-1 (4*3.0) + ip-graded (2*3.7) = 19.4 over 6 TC
    // Wait: on A+ scale, 9.0 is A+ (4.0) and 7.0 is B (3.0) -> (12 + 8) / 6 = 20 / 6 = 3.333333333
    const incRes = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 3.4,
      remainingMode: 'incomplete_courses',
    });
    expect(incRes.baselineCredits).toBe(6);
    expect(incRes.baselineGpa4).toBeCloseTo(20 / 6, 6);
    expect(incRes.remainingCredits).toBe(3);
    // (3.4 * 9 - 20) / 3 = 10.6 / 3 = 3.533333333 -> A (3.7) on A+ scale
    expect(incRes.status).toBe('achievable');
    expect(incRes.requiredGpa4).toBeCloseTo(10.6 / 3, 6);
    expect(incRes.minEquivalentTier).toMatchObject({ letter: 'A', gpa4: 3.7 });

    // Custom credits with default 'projected' baseline (6 TC, 3.333...)
    const customProj = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 3.5,
      remainingMode: 'custom_credits',
      customCredits: 6,
    });
    expect(customProj.baselineCredits).toBe(6);
    expect(customProj.baselineGpa4).toBeCloseTo(20 / 6, 6);
    // (3.5 * 12 - 20) / 6 = 22 / 6 = 3.666666667 -> A (3.7)
    expect(customProj.requiredGpa4).toBeCloseTo(22 / 6, 6);
    expect(customProj.minEquivalentTier?.letter).toBe('A');

    // Custom credits with 'official' baseline (only done-1: 4 TC, 3.0)
    const customOff = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 3.5,
      remainingMode: 'custom_credits',
      customCredits: 6,
      customBaseline: 'official',
    });
    expect(customOff.baselineCredits).toBe(4);
    expect(customOff.baselineGpa4).toBe(3.0);
    // (3.5 * 10 - 12) / 6 = 23 / 6 = 3.833333333 -> A+ (4.0)
    expect(customOff.requiredGpa4).toBeCloseTo(23 / 6, 6);
    expect(customOff.minEquivalentTier?.letter).toBe('A+');
  });

  it('diverges correctly between highest and latest when an incomplete retake replaces an older 3.0 course', () => {
    const sem1: Semester = {
      id: 's1',
      name: 'HK1',
      order: 0,
      courses: [
        makeCourse({
          id: 'core-a',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 9.0 }], // A = 4.0
        }),
        makeCourse({
          id: 'old-b',
          retakeGroupId: 'algo',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // B = 3.0
        }),
      ],
    };
    const sem2: Semester = {
      id: 's2',
      name: 'HK2',
      order: 1,
      courses: [
        makeCourse({
          id: 'retake-algo',
          retakeGroupId: 'algo',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
        }),
      ],
    };

    // Baseline = (3*4.0 + 3*3.0)/6 = 3.5. Target = 3.5.
    // Under 'highest', keeping old-b (3.0) already gives F(0) = 3.5 >= 3.5 -> 'already_met'!
    const highestProfile = makeProfile([sem1, sem2], {
      settings: { roundingMode: '1_decimal', retakePolicy: 'highest' },
    });
    const highestRes = solveTargetGpa(highestProfile, {
      scope: 'cumulative',
      targetGpa4: 3.5,
      remainingMode: 'incomplete_courses',
    });
    expect(highestRes).toEqual({
      status: 'already_met',
      requiredGpa4: 0,
      minEquivalentTier: null,
      maxAchievableGpa4: 4.0,
      baselineGpa4: 3.5,
      baselineCredits: 6,
      remainingCredits: 3,
    });

    // Under 'latest', old-b is unconditionally removed -> remaining 3 TC must earn 3.0 to average 3.5 with 4.0!
    const latestProfile = makeProfile([sem1, sem2], {
      settings: { roundingMode: '1_decimal', retakePolicy: 'latest' },
    });
    const latestRes = solveTargetGpa(latestProfile, {
      scope: 'cumulative',
      targetGpa4: 3.5,
      remainingMode: 'incomplete_courses',
    });
    expect(latestRes.status).toBe('achievable');
    expect(latestRes.requiredGpa4).toBe(3.0);
    expect(latestRes.minEquivalentTier?.letter).toBe('B');
    expect(latestRes.baselineGpa4).toBe(3.5);
    expect(latestRes.baselineCredits).toBe(6);
    expect(latestRes.remainingCredits).toBe(3);
  });

  it('solves mixed incomplete pool (normal + retake) piecewise under highest for equal credits and reports impossible with exact max', () => {
    const sem1: Semester = {
      id: 's1',
      name: 'HK1',
      order: 0,
      courses: [
        makeCourse({
          id: 'done-a',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 8.5 }], // A = 4.0
        }),
        makeCourse({
          id: 'done-c',
          retakeGroupId: 'phys',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 5.5 }], // C = 2.0
        }),
      ],
    };
    const sem2: Semester = {
      id: 's2',
      name: 'HK2',
      order: 1,
      courses: [
        makeCourse({
          id: 'ip-normal',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
        }),
        makeCourse({
          id: 'ip-retake',
          retakeGroupId: 'phys',
          credits: 3,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
        }),
      ],
    };
    const profile = makeProfile([sem1, sem2], {
      settings: { roundingMode: '1_decimal', retakePolicy: 'highest' },
    });

    // F(g):
    // g in [0, 2.0]: (12 + 6 + 3g) / 9 = (18 + 3g) / 9 -> F(0) = 2.0, F(2.0) = 2.6667
    // g in (2.0, 4.0]: (12 + 6g) / 9 -> F(4.0) = 36 / 9 = 4.0
    const belowBreak = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 2.5,
      remainingMode: 'incomplete_courses',
    });
    // (18 + 3g)/9 = 2.5 => 18 + 3g = 22.5 => g = 1.5
    expect(belowBreak.status).toBe('achievable');
    expect(belowBreak.requiredGpa4).toBe(1.5);
    expect(belowBreak.minEquivalentTier?.letter).toBe('D+');

    const aboveBreak = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 3.0,
      remainingMode: 'incomplete_courses',
    });
    // (12 + 6g)/9 = 3.0 => 12 + 6g = 27 => g = 2.5
    expect(aboveBreak.status).toBe('achievable');
    expect(aboveBreak.requiredGpa4).toBe(2.5);
    expect(aboveBreak.minEquivalentTier?.letter).toBe('C+');

    // Now test impossible when done-a is B (3.0) instead of A (4.0): F(4.0) = (9 + 24)/9 = 33/9 = 3.666666667
    const cappedProfile = makeProfile([
      {
        ...sem1,
        courses: [
          makeCourse({
            id: 'done-b',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // B = 3.0
          }),
          sem1.courses[1],
        ],
      },
      sem2,
    ]);
    const impossibleRes = solveTargetGpa(cappedProfile, {
      scope: 'cumulative',
      targetGpa4: 3.8,
      remainingMode: 'incomplete_courses',
    });
    expect(impossibleRes.status).toBe('impossible');
    expect(impossibleRes.requiredGpa4).toBeNull();
    expect(impossibleRes.minEquivalentTier).toBeNull();
    expect(impossibleRes.maxAchievableGpa4).toBeCloseTo(33 / 9, 6);
  });

  it('solves mixed incomplete pool with unequal newCredits !== oldCredits and upward-jump boundaries', () => {
    // Unequal credits: old = 3 TC (2.0), new retake = 4 TC, normal incomplete = 3 TC, completed = 3 TC (3.0)
    const profile = makeProfile([
      {
        id: 's1',
        name: 'HK1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-b',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // 3.0 -> 9
          }),
          makeCourse({
            id: 'old-c',
            retakeGroupId: 'chem',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 5.5 }], // 2.0 -> 6
          }),
        ],
      },
      {
        id: 's2',
        name: 'HK2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-normal',
            credits: 3,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
          makeCourse({
            id: 'ip-retake',
            retakeGroupId: 'chem',
            credits: 4,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    // Interval 1 [0, 2.0]: (15 + 3g)/9 -> F(0)=1.6667, F(2.0)=2.3333
    // Interval 2 (2.0, 4.0]: (9 + 7g)/10 -> F(2.0+)=2.3, F(4.0)=3.7
    const res1 = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 2.2,
      remainingMode: 'incomplete_courses',
    });
    expect(res1.status).toBe('achievable');
    expect(res1.requiredGpa4).toBe(1.6);

    const res2 = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 3.0,
      remainingMode: 'incomplete_courses',
    });
    expect(res2.status).toBe('achievable');
    expect(res2.requiredGpa4).toBe(3.0);

    const resImp = solveTargetGpa(profile, {
      scope: 'cumulative',
      targetGpa4: 3.75,
      remainingMode: 'incomplete_courses',
    });
    expect(resImp.status).toBe('impossible');
    expect(resImp.maxAchievableGpa4).toBe(3.7);

    // Upward jump case: other 3 TC at 1.0 (P=3), old retake 3 TC at 2.0 (P=6), new retake 6 TC (no normal incomplete)
    // Interval 1 [0, 2.0]: F(g) = 9/6 = 1.5
    // Interval 2 (2.0, 4.0]: F(g) = (3 + 6g)/9 -> F(2.0+)=1.6667
    // Target 1.6 falls in the upward jump -> requires strictly > 2.0, so tier must be C+ (2.5), not C (2.0)
    const jumpProfile = makeProfile([
      {
        id: 's1',
        name: 'HK1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-d',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 4.0 }], // D = 1.0
          }),
          makeCourse({
            id: 'old-c',
            retakeGroupId: 'bio',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 5.5 }], // C = 2.0
          }),
        ],
      },
      {
        id: 's2',
        name: 'HK2',
        order: 1,
        courses: [
          makeCourse({
            id: 'new-bio',
            retakeGroupId: 'bio',
            credits: 6,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    const jumpRes = solveTargetGpa(jumpProfile, {
      scope: 'cumulative',
      targetGpa4: 1.6,
      remainingMode: 'incomplete_courses',
    });
    expect(jumpRes.status).toBe('achievable');
    expect(jumpRes.requiredGpa4).toBeGreaterThan(2.0);
    expect(jumpRes.requiredGpa4).toBeLessThanOrEqual(2.0001);
    expect(jumpRes.minEquivalentTier?.letter).toBe('C+');
  });

  it('handles multi-breakpoint retakes including failed (0.0) retake and baselineCredits === 0', () => {
    const multiRetake = makeProfile([
      {
        id: 's1',
        name: 'HK1',
        order: 0,
        courses: [
          makeCourse({
            id: 'f-course',
            retakeGroupId: 'g0',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 3.0 }], // F = 0.0
          }),
          makeCourse({
            id: 'd-course',
            retakeGroupId: 'g1',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 4.0 }], // D = 1.0
          }),
          makeCourse({
            id: 'c-course',
            retakeGroupId: 'g2',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 5.5 }], // C = 2.0
          }),
        ],
      },
      {
        id: 's2',
        name: 'HK2',
        order: 1,
        courses: [
          makeCourse({
            id: 'r0',
            retakeGroupId: 'g0',
            credits: 3,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
          makeCourse({
            id: 'r1',
            retakeGroupId: 'g1',
            credits: 3,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
          makeCourse({
            id: 'r2',
            retakeGroupId: 'g2',
            credits: 3,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    // Base: (0 + 3 + 6) / 9 = 1.0
    // g in (0, 1]: (3 + 6 + 3g)/9 = (9 + 3g)/9 -> at g=1: 12/9 = 1.3333
    // g in (1, 2]: (6 + 6g)/9 -> at g=2: 18/9 = 2.0
    // g in (2, 4]: (9g)/9 = g -> target 2.5 => g = 2.5
    const rLow = solveTargetGpa(multiRetake, {
      scope: 'cumulative',
      targetGpa4: 1.2,
      remainingMode: 'incomplete_courses',
    });
    // (9 + 3g)/9 = 1.2 => 9 + 3g = 10.8 => g = 0.6
    expect(rLow.status).toBe('achievable');
    expect(rLow.requiredGpa4).toBe(0.6);

    const rMid = solveTargetGpa(multiRetake, {
      scope: 'cumulative',
      targetGpa4: 1.8,
      remainingMode: 'incomplete_courses',
    });
    // (6 + 6g)/9 = 1.8 => 6 + 6g = 16.2 => g = 1.7
    expect(rMid.status).toBe('achievable');
    expect(rMid.requiredGpa4).toBe(1.7);

    const rHigh = solveTargetGpa(multiRetake, {
      scope: 'cumulative',
      targetGpa4: 2.5,
      remainingMode: 'incomplete_courses',
    });
    expect(rHigh.status).toBe('achievable');
    expect(rHigh.requiredGpa4).toBe(2.5);

    // Empty baseline with custom credits
    const emptyProfile = makeProfile([]);
    const emptySolved = solveTargetGpa(emptyProfile, {
      scope: 'cumulative',
      targetGpa4: 3.2,
      remainingMode: 'custom_credits',
      customCredits: 15,
    });
    expect(emptySolved).toMatchObject({
      status: 'achievable',
      requiredGpa4: 3.2,
      baselineGpa4: null,
      baselineCredits: 0,
      remainingCredits: 15,
      maxAchievableGpa4: 4.0,
    });
    expect(emptySolved.minEquivalentTier?.letter).toBe('B+');
  });

  it('integrates cleanly with createSampleSemesters()', () => {
    const sampleProfile = makeProfile(createSampleSemesters());
    // Sample semesters:
    // HK1: 4 TC (8.35->8.4 B+ 3.5), 4 TC (8.95->9.0 A 4.0), 3 TC retake (6.05->6.1 C 2.0), 1 TC excluded
    // HK2: 3 TC incomplete, 3 TC graded in_progress (8.6 B+->A 4.0), 3 TC incomplete retake
    const res = solveTargetGpa(sampleProfile, {
      scope: 'cumulative',
      targetGpa4: 3.6,
      remainingMode: 'incomplete_courses',
    });

    expect(res.status).toBe('achievable');
    expect(res.baselineCredits).toBe(14);
    expect(res.remainingCredits).toBe(6);
    expect(res.requiredGpa4).not.toBeNull();
    expect(res.minEquivalentTier).not.toBeNull();
  });

  it('handles retaking a max-grade (4.0) course and exact tier boundary matching for minEquivalentTier', () => {
    const maxRetakeProfile = makeProfile([
      {
        id: 's1',
        name: 'HK1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-b',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // 3.0
          }),
          makeCourse({
            id: 'done-a-retaken',
            retakeGroupId: 'top',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 9.0 }], // 4.0
          }),
        ],
      },
      {
        id: 's2',
        name: 'HK2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-top-retake',
            retakeGroupId: 'top',
            credits: 3,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    const impossibleMax = solveTargetGpa(maxRetakeProfile, {
      scope: 'cumulative',
      targetGpa4: 3.8,
      remainingMode: 'incomplete_courses',
    });
    expect(impossibleMax).toEqual({
      status: 'impossible',
      requiredGpa4: null,
      minEquivalentTier: null,
      maxAchievableGpa4: 3.5,
      baselineGpa4: 3.5,
      baselineCredits: 6,
      remainingCredits: 3,
    });

    // Exact boundary for minEquivalentTier: requiredGpa4 === 3.5 picks B+ (3.5), while 3.500001 picks A (4.0)
    const boundaryProfile = makeProfile([
      {
        id: 's1',
        name: 'HK1',
        order: 0,
        courses: [
          makeCourse({
            id: 'b1',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // 3.0
          }),
        ],
      },
      {
        id: 's2',
        name: 'HK2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip1',
            credits: 3,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    const exactBPlus = solveTargetGpa(boundaryProfile, {
      scope: 'cumulative',
      targetGpa4: 3.25,
      remainingMode: 'incomplete_courses',
    });
    expect(exactBPlus.requiredGpa4).toBe(3.5);
    expect(exactBPlus.minEquivalentTier?.letter).toBe('B+');

    const slightlyAboveBPlus = solveTargetGpa(boundaryProfile, {
      scope: 'cumulative',
      targetGpa4: 3.250001,
      remainingMode: 'incomplete_courses',
    });
    expect(slightlyAboveBPlus.requiredGpa4).toBe(3.500002);
    expect(slightlyAboveBPlus.minEquivalentTier?.letter).toBe('A');
  });

  it('deduplicates multiple incomplete in_progress courses sharing retakeGroupId using the latest attempt', () => {
    // With baseline attempt (old-c: 3 TC, 2.0) + completed core (4 TC, 3.0) + 2 incomplete retakes (3 TC in HK2, 4 TC in HK3)
    const withBaselineProfile = makeProfile(
      [
        {
          id: 's1',
          name: 'HK1',
          order: 0,
          courses: [
            makeCourse({
              id: 'core',
              credits: 4,
              status: 'completed',
              components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // 3.0 -> 12
            }),
            makeCourse({
              id: 'old-c',
              retakeGroupId: 'algo',
              credits: 3,
              status: 'completed',
              components: [{ id: '1', name: 'CK', weightPercent: 100, score: 5.5 }], // 2.0 -> 6
            }),
          ],
        },
        {
          id: 's2',
          name: 'HK2',
          order: 1,
          courses: [
            makeCourse({
              id: 'ip-retake-1',
              retakeGroupId: 'algo',
              credits: 3,
              status: 'in_progress',
              components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
            }),
          ],
        },
        {
          id: 's3',
          name: 'HK3',
          order: 2,
          courses: [
            makeCourse({
              id: 'ip-retake-2',
              retakeGroupId: 'algo',
              credits: 4,
              status: 'in_progress',
              components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
            }),
          ],
        },
      ],
      { settings: { roundingMode: '1_decimal', retakePolicy: 'latest' } },
    );

    // Latest incomplete retake is ip-retake-2 (4 TC). Total credits = 4 + 4 = 8.
    // Target 3.2 => (3.2 * 8 - 12) / 4 = 13.6 / 4 = 3.4
    const latestWithBaseline = solveTargetGpa(withBaselineProfile, {
      scope: 'cumulative',
      targetGpa4: 3.2,
      remainingMode: 'incomplete_courses',
    });
    expect(latestWithBaseline.remainingCredits).toBe(4);
    expect(latestWithBaseline.status).toBe('achievable');
    expect(latestWithBaseline.requiredGpa4).toBe(3.4);

    // Same setup under 'highest' still uses 4 remaining credits (latest incomplete attempt)
    const highestWithBaseline = solveTargetGpa(
      {
        ...withBaselineProfile,
        settings: { roundingMode: '1_decimal', retakePolicy: 'highest' },
      },
      {
        scope: 'cumulative',
        targetGpa4: 3.2,
        remainingMode: 'incomplete_courses',
      },
    );
    expect(highestWithBaseline.remainingCredits).toBe(4);
    expect(highestWithBaseline.status).toBe('achievable');
    expect(highestWithBaseline.requiredGpa4).toBe(3.4);

    // Without baseline attempt: 2 incomplete courses share retakeGroupId -> only latest (4 TC) counts in newCredits
    const withoutBaselineProfile = makeProfile([
      {
        id: 's1',
        name: 'HK1',
        order: 0,
        courses: [
          makeCourse({
            id: 'core',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // 3.0 -> 9
          }),
        ],
      },
      {
        id: 's2',
        name: 'HK2',
        order: 1,
        courses: [
          makeCourse({
            id: 'ip-1',
            retakeGroupId: 'phy',
            credits: 3,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
        ],
      },
      {
        id: 's3',
        name: 'HK3',
        order: 2,
        courses: [
          makeCourse({
            id: 'ip-2',
            retakeGroupId: 'phy',
            credits: 4,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
          }),
        ],
      },
    ]);

    const noBaselineRes = solveTargetGpa(withoutBaselineProfile, {
      scope: 'cumulative',
      targetGpa4: 3.4,
      remainingMode: 'incomplete_courses',
    });
    expect(noBaselineRes.remainingCredits).toBe(4);
    expect(noBaselineRes.status).toBe('achievable');
    // (3.4 * 7 - 9) / 4 = 14.8 / 4 = 3.7
    expect(noBaselineRes.requiredGpa4).toBe(3.7);
  });

  it('does not let an earlier incomplete course replace a later completed attempt under latest policy', () => {
    const outOfOrderOnly = makeProfile(
      [
        {
          id: 's1',
          name: 'HK1',
          order: 0,
          courses: [
            makeCourse({
              id: 'early-incomplete',
              retakeGroupId: 'chem',
              credits: 3,
              status: 'in_progress',
              components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
            }),
          ],
        },
        {
          id: 's2',
          name: 'HK2',
          order: 1,
          courses: [
            makeCourse({
              id: 'later-completed',
              retakeGroupId: 'chem',
              credits: 3,
              status: 'completed',
              components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // 3.0
            }),
          ],
        },
      ],
      { settings: { roundingMode: '1_decimal', retakePolicy: 'latest' } },
    );

    const noRem = solveTargetGpa(outOfOrderOnly, {
      scope: 'cumulative',
      targetGpa4: 3.5,
      remainingMode: 'incomplete_courses',
    });
    expect(noRem.status).toBe('no_remaining_credits');
    expect(noRem.remainingCredits).toBe(0);
    expect(noRem.baselineCredits).toBe(3);
    expect(noRem.baselineGpa4).toBe(3.0);

    // With another normal incomplete course in HK2, only that normal 3 TC counts as remaining
    const outOfOrderWithExtra = makeProfile(
      [
        outOfOrderOnly.semesters[0],
        {
          ...outOfOrderOnly.semesters[1],
          courses: [
            ...outOfOrderOnly.semesters[1].courses,
            makeCourse({
              id: 'normal-incomplete',
              credits: 3,
              status: 'in_progress',
              components: [{ id: '1', name: 'CK', weightPercent: 100, score: null }],
            }),
          ],
        },
      ],
      { settings: { roundingMode: '1_decimal', retakePolicy: 'latest' } },
    );

    const withExtraRes = solveTargetGpa(outOfOrderWithExtra, {
      scope: 'cumulative',
      targetGpa4: 3.5,
      remainingMode: 'incomplete_courses',
    });
    expect(withExtraRes.status).toBe('achievable');
    expect(withExtraRes.remainingCredits).toBe(3);
    expect(withExtraRes.baselineCredits).toBe(3);
    expect(withExtraRes.baselineGpa4).toBe(3.0);
    expect(withExtraRes.requiredGpa4).toBe(4.0);
  });
});
