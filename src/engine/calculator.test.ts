import { describe, expect, it } from 'vitest';
import {
  computeCumulativeGpa,
  computeSemesterGpa,
  computeWeightedGpa,
  deduplicateRetakes,
  evaluateCourse,
  lookupScaleTier,
} from './calculator';
import {
  COMPONENT_TEMPLATES,
  createDefaultProfile,
  createSampleSemesters,
  DEFAULT_SCALE_VN_A_PLUS,
  DEFAULT_SCALE_VN_STANDARD,
} from './presets';
import {
  applyRounding,
  minRawScoreForThreshold,
  normalizeFloat,
  roundHalfUp,
} from './rounding';
import type { Course, CourseEvaluation, GradeScaleTier, Semester } from './types';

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

describe('rounding helpers', () => {
  it('rescues IEEE-754 float underflow and applies half-up rounding cleanly', () => {
    expect(applyRounding(8.449999999999999, '1_decimal')).toBe(8.5);
    expect(applyRounding(8.449, '1_decimal')).toBe(8.4);
    expect(applyRounding(8.45, '1_decimal')).toBe(8.5);

    expect(applyRounding(1.005, '2_decimals')).toBe(1.01);
    expect(applyRounding(8.444, '2_decimals')).toBe(8.44);
    expect(applyRounding(8.445, '2_decimals')).toBe(8.45);

    expect(applyRounding(7.0 * 0.1 + 8.0 * 0.3 + 9.0 * 0.6, 'none')).toBe(8.5);
    expect(applyRounding(8.3333333333, 'none')).toBe(8.333333);
    expect(roundHalfUp(8.499999999999998, 1)).toBe(8.5);
  });

  it('normalizes IEEE-754 noise and avoids -0', () => {
    expect(normalizeFloat(0.1 + 0.2)).toBe(0.3);
    expect(Object.is(normalizeFloat(-0), 0)).toBe(true);
    expect(Object.is(roundHalfUp(-0, 1), 0)).toBe(true);
  });

  it('computes minimum raw score thresholds for each rounding mode', () => {
    expect(minRawScoreForThreshold(8.5, '1_decimal')).toBe(8.45);
    expect(minRawScoreForThreshold(6.7, '1_decimal')).toBe(6.65);
    expect(minRawScoreForThreshold(8.5, '2_decimals')).toBe(8.495);
    expect(minRawScoreForThreshold(8.5, 'none')).toBe(8.5);
    expect(minRawScoreForThreshold(0, '1_decimal')).toBe(0);
  });
});

describe('presets', () => {
  it('provides descending Vietnamese standard and A+ grading scales anchored at 0', () => {
    expect(DEFAULT_SCALE_VN_STANDARD.map((t) => [t.letter, t.minScore10, t.gpa4])).toEqual([
      ['A', 8.5, 4.0],
      ['B+', 8.0, 3.5],
      ['B', 7.0, 3.0],
      ['C+', 6.5, 2.5],
      ['C', 5.5, 2.0],
      ['D+', 5.0, 1.5],
      ['D', 4.0, 1.0],
      ['F', 0, 0.0],
    ]);

    expect(DEFAULT_SCALE_VN_A_PLUS.map((t) => [t.letter, t.minScore10, t.gpa4])).toEqual([
      ['A+', 9.0, 4.0],
      ['A', 8.5, 3.7],
      ['B+', 8.0, 3.5],
      ['B', 7.0, 3.0],
      ['C+', 6.5, 2.5],
      ['C', 5.5, 2.0],
      ['D+', 5.0, 1.5],
      ['D', 4.0, 1.0],
      ['F', 0, 0.0],
    ]);
  });

  it('provides 10/30/60, 20/30/50, and 100% component templates', () => {
    const sums = COMPONENT_TEMPLATES.map((tpl) =>
      tpl.components.reduce((acc, c) => acc + c.weightPercent, 0),
    );
    expect(sums).toEqual([100, 100, 100]);
    expect(COMPONENT_TEMPLATES).toHaveLength(3);
  });

  it('creates isolated default profiles and valid sample semesters in Vietnamese', () => {
    const profileA = createDefaultProfile();
    const profileB = createDefaultProfile('Bạn A');

    expect(profileA.name).toBe('Hồ sơ của tôi');
    expect(profileB.name).toBe('Bạn A');
    expect(profileA.id).not.toBe(profileB.id);
    expect(profileA.settings).toEqual({ roundingMode: '1_decimal', retakePolicy: 'highest' });
    expect(profileA.semesters).toEqual([]);
    expect(profileA.gradingScale).not.toBe(DEFAULT_SCALE_VN_STANDARD);
    expect(Number.isNaN(Date.parse(profileA.updatedAt))).toBe(false);

    const sample = createSampleSemesters();
    expect(sample.length).toBeGreaterThanOrEqual(2);
    expect(sample.some((s) => s.courses.some((c) => c.status === 'in_progress'))).toBe(true);
    expect(sample.some((s) => s.courses.some((c) => c.status === 'completed'))).toBe(true);

    const sampleGpa = computeCumulativeGpa(sample, DEFAULT_SCALE_VN_STANDARD, profileA.settings);
    expect(sampleGpa.official.countedCredits).toBe(11);
    expect(sampleGpa.projected.countedCredits).toBe(14);
    expect(sampleGpa.nonGpaCredits).toBe(1);
  });
});

describe('lookupScaleTier & evaluateCourse', () => {
  it('sorts unsorted grading scale descending and classifies boundary scores accurately', () => {
    const shuffled: GradeScaleTier[] = [...DEFAULT_SCALE_VN_STANDARD].reverse();
    expect(lookupScaleTier(8.5, shuffled).letter).toBe('A');
    expect(lookupScaleTier(8.499999999999998, shuffled).letter).toBe('A');
    expect(lookupScaleTier(8.49, shuffled).letter).toBe('B+');
    expect(lookupScaleTier(0, shuffled).letter).toBe('F');

    expect(lookupScaleTier(9.0, DEFAULT_SCALE_VN_A_PLUS).letter).toBe('A+');
    expect(lookupScaleTier(8.5, DEFAULT_SCALE_VN_A_PLUS)).toMatchObject({ letter: 'A', gpa4: 3.7 });
  });

  it('classifies weighted sum 7.0*0.1 + 8.0*0.3 + 9.0*0.6 === 8.5 as A', () => {
    const course = makeCourse({
      id: 'c-drift-1',
      components: [
        { id: '1', name: 'CC', weightPercent: 10, score: 7.0 },
        { id: '2', name: 'GK', weightPercent: 30, score: 8.0 },
        { id: '3', name: 'CK', weightPercent: 60, score: 9.0 },
      ],
    });

    const evalResult = evaluateCourse(course, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    expect(evalResult.state).toBe('graded');
    expect(evalResult.rawScore10).toBe(8.5);
    expect(evalResult.effectiveScore10).toBe(8.5);
    expect(evalResult.letter).toBe('A');
    expect(evalResult.gpa4).toBe(4.0);
  });

  it('rescues weighted sum 9.0*0.1 + 8.0*0.2 + 8.5*0.7 (8.449999999999999) to 8.5 (A) under 1_decimal', () => {
    const course = makeCourse({
      id: 'c-drift-2',
      components: [
        { id: '1', name: 'CC', weightPercent: 10, score: 9.0 },
        { id: '2', name: 'GK', weightPercent: 20, score: 8.0 },
        { id: '3', name: 'CK', weightPercent: 70, score: 8.5 },
      ],
    });

    const oneDec = evaluateCourse(course, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    expect(oneDec.rawScore10).toBe(8.45);
    expect(oneDec.effectiveScore10).toBe(8.5);
    expect(oneDec.letter).toBe('A');

    const twoDec = evaluateCourse(course, DEFAULT_SCALE_VN_STANDARD, '2_decimals');
    expect(twoDec.effectiveScore10).toBe(8.45);
    expect(twoDec.letter).toBe('B+');
  });

  it('returns weight_invalid when component weights do not sum to 100%', () => {
    const under = makeCourse({
      id: 'c-under',
      components: [
        { id: '1', name: 'CC', weightPercent: 30, score: 9 },
        { id: '2', name: 'CK', weightPercent: 60, score: 9 },
      ],
    });
    const over = makeCourse({
      id: 'c-over',
      components: [
        { id: '1', name: 'CC', weightPercent: 50, score: 9 },
        { id: '2', name: 'CK', weightPercent: 60, score: 9 },
      ],
    });

    const resUnder = evaluateCourse(under, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    expect(resUnder.state).toBe('weight_invalid');
    expect(resUnder.weightSum).toBe(90);
    expect(resUnder.effectiveScore10).toBeNull();
    expect(resUnder.gpa4).toBeNull();

    const resOver = evaluateCourse(over, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    expect(resOver.state).toBe('weight_invalid');
    expect(resOver.weightSum).toBe(110);
    expect(resOver.effectiveScore10).toBeNull();
    expect(resOver.gpa4).toBeNull();

    const singleOver = makeCourse({
      id: 'c-single-over',
      components: [
        { id: '1', name: 'GK', weightPercent: 110, score: 8 },
        { id: '2', name: 'CK', weightPercent: 10, score: 8 },
      ],
    });
    const resSingleOver = evaluateCourse(singleOver, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    expect(resSingleOver.state).toBe('weight_invalid');
    expect(resSingleOver.weightSum).toBe(120);

    const negativeAndOver = makeCourse({
      id: 'c-neg-over',
      components: [
        { id: '1', name: 'CC', weightPercent: -10, score: 8 },
        { id: '2', name: 'CK', weightPercent: 110, score: 8 },
      ],
    });
    const resNegOver = evaluateCourse(negativeAndOver, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    expect(resNegOver.state).toBe('weight_invalid');
    expect(resNegOver.weightSum).toBe(110);
  });

  it('returns incomplete with earnedPoints10 and remainingWeight when score is null', () => {
    const partial = makeCourse({
      id: 'c-partial',
      status: 'in_progress',
      components: [
        { id: '1', name: 'CC', weightPercent: 10, score: 9.0 },
        { id: '2', name: 'GK', weightPercent: 30, score: 7.5 },
        { id: '3', name: 'CK', weightPercent: 60, score: null },
      ],
    });

    const evalResult = evaluateCourse(partial, DEFAULT_SCALE_VN_STANDARD, '1_decimal');
    expect(evalResult.state).toBe('incomplete');
    expect(evalResult.weightSum).toBe(100);
    expect(evalResult.earnedPoints10).toBe(3.15);
    expect(evalResult.remainingWeight).toBe(60);
    expect(evalResult.rawScore10).toBeNull();
    expect(evalResult.effectiveScore10).toBeNull();
    expect(evalResult.tier).toBeNull();
    expect(evalResult.gpa4).toBeNull();
    expect(evalResult.letter).toBeNull();
  });
});

describe('computeSemesterGpa & computeWeightedGpa', () => {
  it('returns null GPAs when no counted credits exist', () => {
    expect(computeWeightedGpa([])).toEqual({
      gpa4: null,
      gpa10: null,
      countedCredits: 0,
      courseCount: 0,
    });
  });

  it('separates completed (official), in_progress (projected), excluded (nonGpaCredits), and ignores invalid/incomplete courses', () => {
    const semester: Semester = {
      id: 'sem-1',
      name: 'HK1',
      order: 0,
      courses: [
        makeCourse({
          id: 'done-a',
          credits: 4,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 9.0 }], // A=4.0
        }),
        makeCourse({
          id: 'sim-b',
          credits: 2,
          status: 'in_progress',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // B=3.0
        }),
        makeCourse({
          id: 'inc-ip',
          credits: 3,
          status: 'in_progress',
          components: [
            { id: '1', name: 'GK', weightPercent: 40, score: 8.0 },
            { id: '2', name: 'CK', weightPercent: 60, score: null },
          ],
        }),
        makeCourse({
          id: 'bad-weight',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 90, score: 10.0 }],
        }),
        makeCourse({
          id: 'pe-excl',
          credits: 2,
          status: 'excluded',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 5.0 }],
        }),
      ],
    };

    const result = computeSemesterGpa(semester, DEFAULT_SCALE_VN_STANDARD, '1_decimal');

    expect(result.official).toEqual({
      gpa4: 4.0,
      gpa10: 9.0,
      countedCredits: 4,
      courseCount: 1,
    });

    // Projected = (4*4.0 + 2*3.0)/6 = 22/6 = 3.666666667, (4*9 + 2*7)/6 = 50/6 = 8.333333333
    expect(result.projected.countedCredits).toBe(6);
    expect(result.projected.courseCount).toBe(2);
    expect(result.projected.gpa4).toBeCloseTo(22 / 6, 6);
    expect(result.projected.gpa10).toBeCloseTo(50 / 6, 6);

    expect(result.nonGpaCredits).toBe(2);
    expect(result.evaluations['bad-weight']?.state).toBe('weight_invalid');
    expect(result.evaluations['inc-ip']?.state).toBe('incomplete');
  });
});

describe('deduplicateRetakes & computeCumulativeGpa', () => {
  it('treats empty or whitespace retakeGroupId as standalone courses', () => {
    const evalA: CourseEvaluation = {
      courseId: 'c1',
      state: 'graded',
      weightSum: 100,
      rawScore10: 8.5,
      effectiveScore10: 8.5,
      tier: DEFAULT_SCALE_VN_STANDARD[0],
      gpa4: 4.0,
      letter: 'A',
      earnedPoints10: 8.5,
      remainingWeight: 0,
    };
    const evalB: CourseEvaluation = { ...evalA, courseId: 'c2', gpa4: 3.0 };
    const evalC: CourseEvaluation = { ...evalA, courseId: 'c3', gpa4: 2.0 };

    const entries = [
      {
        course: makeCourse({ id: 'c1', retakeGroupId: undefined }),
        semesterOrder: 0,
        courseIndex: 0,
        evalResult: evalA,
      },
      {
        course: makeCourse({ id: 'c2', retakeGroupId: '' }),
        semesterOrder: 1,
        courseIndex: 0,
        evalResult: evalB,
      },
      {
        course: makeCourse({ id: 'c3', retakeGroupId: '   ' }),
        semesterOrder: 2,
        courseIndex: 0,
        evalResult: evalC,
      },
    ];

    expect(deduplicateRetakes(entries, 'highest')).toHaveLength(3);
    expect(deduplicateRetakes(entries, 'latest')).toHaveLength(3);
  });

  it('handles a 3-attempt retake chain across semesters (2.0, 3.5, 3.0) under highest vs latest', () => {
    const sem1: Semester = {
      id: 's1',
      name: 'HK1',
      order: 0,
      courses: [
        makeCourse({
          id: 'attempt-1',
          retakeGroupId: 'math-1',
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
          id: 'attempt-2',
          retakeGroupId: 'math-1',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 8.0 }], // B+ = 3.5
        }),
      ],
    };
    const sem3: Semester = {
      id: 's3',
      name: 'HK3',
      order: 2,
      courses: [
        makeCourse({
          id: 'attempt-3',
          retakeGroupId: 'math-1',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.0 }], // B = 3.0
        }),
        makeCourse({
          id: 'other-course',
          credits: 3,
          status: 'completed',
          components: [{ id: '1', name: 'CK', weightPercent: 100, score: 9.0 }], // A = 4.0
        }),
      ],
    };

    // Each semester independently keeps its own attempt
    expect(computeSemesterGpa(sem1, DEFAULT_SCALE_VN_STANDARD, '1_decimal').official.gpa4).toBe(2.0);
    expect(computeSemesterGpa(sem2, DEFAULT_SCALE_VN_STANDARD, '1_decimal').official.gpa4).toBe(3.5);
    expect(computeSemesterGpa(sem3, DEFAULT_SCALE_VN_STANDARD, '1_decimal').official.gpa4).toBe(3.5);

    const highest = computeCumulativeGpa([sem1, sem2, sem3], DEFAULT_SCALE_VN_STANDARD, {
      roundingMode: '1_decimal',
      retakePolicy: 'highest',
    });
    expect(highest.official.countedCredits).toBe(6);
    expect(highest.official.gpa4).toBe(3.75); // (3.5 + 4.0) / 2
    expect(highest.countedOfficialIds).toEqual(new Set(['attempt-2', 'other-course']));

    const latest = computeCumulativeGpa([sem1, sem2, sem3], DEFAULT_SCALE_VN_STANDARD, {
      roundingMode: '1_decimal',
      retakePolicy: 'latest',
    });
    expect(latest.official.countedCredits).toBe(6);
    expect(latest.official.gpa4).toBe(3.5); // (3.0 + 4.0) / 2
    expect(latest.countedOfficialIds).toEqual(new Set(['attempt-3', 'other-course']));
  });

  it('retains higher completed retake in projected GPA under highest, but substitutes simulated lower retake under latest', () => {
    const semesters: Semester[] = [
      {
        id: 's1',
        name: 'HK1',
        order: 0,
        courses: [
          makeCourse({
            id: 'done-1',
            retakeGroupId: 'grp-1',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 8.0 }], // B+ = 3.5
          }),
          makeCourse({
            id: 'excl-1',
            credits: 2,
            status: 'excluded',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 5.0 }],
          }),
        ],
      },
      {
        id: 's2',
        name: 'HK2',
        order: 1,
        courses: [
          makeCourse({
            id: 'sim-retake',
            retakeGroupId: 'grp-1',
            credits: 3,
            status: 'in_progress',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 5.5 }], // C = 2.0
          }),
        ],
      },
    ];

    const highest = computeCumulativeGpa(semesters, DEFAULT_SCALE_VN_STANDARD, {
      roundingMode: '1_decimal',
      retakePolicy: 'highest',
    });
    expect(highest.official.gpa4).toBe(3.5);
    expect(highest.projected.gpa4).toBe(3.5);
    expect(highest.countedProjectedIds).toEqual(new Set(['done-1']));
    expect(highest.nonGpaCredits).toBe(2);

    const latest = computeCumulativeGpa(semesters, DEFAULT_SCALE_VN_STANDARD, {
      roundingMode: '1_decimal',
      retakePolicy: 'latest',
    });
    expect(latest.official.gpa4).toBe(3.5);
    expect(latest.projected.gpa4).toBe(2.0);
    expect(latest.countedProjectedIds).toEqual(new Set(['sim-retake']));
  });

  it('uses effectiveScore10 then latest chronology as deterministic tie-breakers under highest', () => {
    const semesters: Semester[] = [
      {
        id: 's1',
        name: 'HK1',
        order: 0,
        courses: [
          makeCourse({
            id: 'a1',
            retakeGroupId: 'tie',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.1 }], // B=3.0, 7.1
          }),
          makeCourse({
            id: 'a2',
            retakeGroupId: 'tie',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.5 }], // B=3.0, 7.5
          }),
        ],
      },
      {
        id: 's2',
        name: 'HK2',
        order: 1,
        courses: [
          makeCourse({
            id: 'a3',
            retakeGroupId: 'tie',
            credits: 3,
            status: 'completed',
            components: [{ id: '1', name: 'CK', weightPercent: 100, score: 7.5 }], // B=3.0, 7.5 (later)
          }),
        ],
      },
    ];

    const result = computeCumulativeGpa(semesters, DEFAULT_SCALE_VN_STANDARD, {
      roundingMode: '1_decimal',
      retakePolicy: 'highest',
    });
    expect(result.countedOfficialIds).toEqual(new Set(['a3']));
  });
});
