import { normalizeFloat } from '../engine/rounding';
import type { CourseEvaluation, GradeScaleTier, Semester } from '../engine/types';

/**
 * Formats a 4.0 or 10.0 GPA value to 2 decimal places, returning "--" when unavailable.
 */
export function formatGpa(value: number | null): string {
  return value === null ? '--' : value.toFixed(2);
}

/**
 * Formats credit counts without floating-point noise (e.g., 14 or 3.5).
 */
export function formatCredits(value: number): string {
  return String(normalizeFloat(value));
}

/**
 * Formats the grading scale's maximum 4.0 GPA value cleanly (e.g., "4.0").
 */
export function formatScaleMax(value: number): string {
  const norm = normalizeFloat(value);
  return Number.isInteger(norm * 10) ? norm.toFixed(1) : norm.toFixed(2);
}

/**
 * Formats a 10-scale threshold score without trailing floating-point artifacts.
 */
export function formatScore10(value: number): string {
  const norm = normalizeFloat(value);
  return Number.isInteger(norm * 10) ? norm.toFixed(1) : String(norm);
}

/**
 * Returns the highest finite positive 4.0 GPA defined in the grading scale, defaulting to 4.0.
 */
export function getMaxScaleGpa4(scale: GradeScaleTier[]): number {
  if (scale.length === 0) {
    return 4.0;
  }
  const max = Math.max(...scale.map((tier) => tier.gpa4));
  return Number.isFinite(max) && max > 0 ? max : 4.0;
}

/**
 * Checks whether a semester contains at least one graded in-progress course with positive credits.
 */
export function hasGradedInProgressInSemester(
  semester: Semester | null,
  evaluations: Record<string, CourseEvaluation> | undefined,
): boolean {
  if (!semester || !evaluations) {
    return false;
  }
  return semester.courses.some(
    (course) =>
      course.status === 'in_progress' &&
      Number.isFinite(course.credits) &&
      course.credits > 0 &&
      evaluations[course.id]?.state === 'graded',
  );
}
