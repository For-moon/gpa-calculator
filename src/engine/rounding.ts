import type { RoundingMode } from './types';

const FLOAT_EPSILON = 1e-9;
const NORMALIZE_FACTOR = 1e9;

/**
 * Normalizes minor IEEE-754 floating-point representation noise (e.g., 0.1 + 0.2 or 8.449999999999999)
 * while preserving 9 decimal places of precision and avoiding -0.
 */
export function normalizeFloat(value: number): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  if (Math.abs(value) >= 1e6) {
    return value === 0 ? 0 : value;
  }
  const normalized = Math.round(value * NORMALIZE_FACTOR) / NORMALIZE_FACTOR;
  return normalized === 0 ? 0 : normalized;
}

/**
 * Rounds a number half-up with a 1e-9 epsilon rescue for IEEE-754 representation underflow.
 */
export function roundHalfUp(value: number, decimals: number): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  const safeDecimals = Math.max(0, Math.trunc(decimals));
  const factor = 10 ** safeDecimals;
  const sign = value < 0 ? -1 : 1;
  const rounded =
    (sign * Math.floor(Math.abs(value) * factor + FLOAT_EPSILON + 0.5)) / factor;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Applies the profile's 10-scale rounding rule prior to grading-scale classification.
 */
export function applyRounding(score10: number, mode: RoundingMode): number {
  switch (mode) {
    case '1_decimal':
      return roundHalfUp(score10, 1);
    case '2_decimals':
      return roundHalfUp(score10, 2);
    case 'none':
      return roundHalfUp(score10, 6);
  }
}

/**
 * Computes the minimum raw 10-scale score required so that applyRounding(raw, mode) >= minScore10.
 */
export function minRawScoreForThreshold(minScore10: number, mode: RoundingMode): number {
  switch (mode) {
    case '1_decimal':
      return normalizeFloat(Math.max(0, minScore10 - 0.05));
    case '2_decimals':
      return normalizeFloat(Math.max(0, minScore10 - 0.005));
    case 'none':
      return normalizeFloat(Math.max(0, minScore10));
  }
}
