import { normalizeFloat } from './rounding';
import type {
  AppWorkspace,
  Course,
  CourseStatus,
  GradeComponent,
  GradeScaleTier,
  Profile,
  ProfileSettings,
  RetakePolicy,
  RoundingMode,
  Semester,
  ValidationResult,
} from './types';

export type ImportValidationResult =
  | { ok: true; kind: 'profile'; profile: Profile }
  | { ok: true; kind: 'workspace'; workspace: AppWorkspace }
  | { ok: false; errors: string[] };

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_ROUNDING_MODES = new Set<RoundingMode>(['1_decimal', '2_decimals', 'none']);
const VALID_RETAKE_POLICIES = new Set<RetakePolicy>(['highest', 'latest']);
const VALID_COURSE_STATUSES = new Set<CourseStatus>(['completed', 'in_progress', 'excluded']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasDangerousKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasDangerousKey);
  }
  if (!isPlainObject(value)) {
    return false;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      return true;
    }
    if (hasDangerousKey(value[key])) {
      return true;
    }
  }
  return false;
}

function sanitizeTier(tier: GradeScaleTier): GradeScaleTier {
  return {
    id: tier.id,
    minScore10: tier.minScore10,
    letter: tier.letter.trim(),
    gpa4: tier.gpa4,
  };
}

function sanitizeComponent(component: GradeComponent): GradeComponent {
  return {
    id: component.id,
    name: component.name,
    weightPercent: component.weightPercent,
    score: component.score,
  };
}

function sanitizeCourse(course: Course): Course {
  const sanitized: Course = {
    id: course.id,
    name: course.name,
    credits: course.credits,
    status: course.status,
    components: course.components.map(sanitizeComponent),
  };
  if (typeof course.code === 'string') {
    sanitized.code = course.code;
  }
  if (typeof course.retakeGroupId === 'string') {
    sanitized.retakeGroupId = course.retakeGroupId;
  }
  return sanitized;
}

function sanitizeSemester(semester: Semester): Semester {
  return {
    id: semester.id,
    name: semester.name,
    order: semester.order,
    courses: semester.courses.map(sanitizeCourse),
  };
}

function sanitizeSettings(settings: ProfileSettings): ProfileSettings {
  return {
    roundingMode: settings.roundingMode,
    retakePolicy: settings.retakePolicy,
  };
}

export function sanitizeProfile(profile: Profile): Profile {
  return {
    id: profile.id,
    name: profile.name,
    updatedAt: profile.updatedAt,
    settings: sanitizeSettings(profile.settings),
    gradingScale: profile.gradingScale.map(sanitizeTier),
    semesters: profile.semesters.map(sanitizeSemester),
  };
}

export function sanitizeWorkspace(workspace: AppWorkspace): AppWorkspace {
  return {
    schemaVersion: 1,
    activeProfileId: workspace.activeProfileId,
    profiles: workspace.profiles.map(sanitizeProfile),
  };
}

/**
 * Validates a custom or preset grading scale without mutating the input array.
 */
export function validateGradingScale(tiers: GradeScaleTier[]): ValidationResult {
  const errors: string[] = [];

  if (!Array.isArray(tiers) || tiers.length === 0) {
    return {
      valid: false,
      errors: ['Thang điểm phải có ít nhất một mức điểm.'],
    };
  }

  const seenMinScores = new Set<number>();
  let hasZeroTier = false;

  tiers.forEach((tier, index) => {
    const label = `Mức điểm #${index + 1}`;
    if (!isPlainObject(tier)) {
      errors.push(`${label} không đúng định dạng đối tượng.`);
      return;
    }

    if (!isNonEmptyString(tier.id)) {
      errors.push(`${label}: thiếu mã định danh (id) hợp lệ.`);
    }

    if (!isNonEmptyString(tier.letter)) {
      errors.push(`${label}: điểm chữ không được để trống.`);
    }

    if (!isFiniteNumber(tier.minScore10) || tier.minScore10 < 0 || tier.minScore10 > 10) {
      errors.push(`${label}: ngưỡng điểm hệ 10 phải nằm trong khoảng từ 0 đến 10.`);
    } else {
      const normalizedMin = normalizeFloat(tier.minScore10);
      if (seenMinScores.has(normalizedMin)) {
        errors.push(`${label}: ngưỡng điểm ${tier.minScore10} bị trùng lặp.`);
      } else {
        seenMinScores.add(normalizedMin);
      }
      if (Math.abs(normalizedMin) < 1e-9) {
        hasZeroTier = true;
      }
    }

    if (!isFiniteNumber(tier.gpa4) || tier.gpa4 < 0) {
      errors.push(`${label}: điểm hệ 4 phải là số không âm.`);
    }
  });

  if (!hasZeroTier) {
    errors.push('Thang điểm phải có mức sàn bắt đầu từ 0 điểm.');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Exports a single profile as formatted JSON with schemaVersion 1 envelope.
 */
export function exportProfileJson(profile: Profile): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      kind: 'profile',
      exportedAt: new Date().toISOString(),
      profile: sanitizeProfile(profile),
    },
    null,
    2,
  );
}

/**
 * Exports a full workspace as formatted JSON with schemaVersion 1 envelope.
 */
export function exportWorkspaceJson(workspace: AppWorkspace): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      kind: 'workspace',
      exportedAt: new Date().toISOString(),
      workspace: sanitizeWorkspace(workspace),
    },
    null,
    2,
  );
}

function parseComponent(raw: unknown, prefix: string, errors: string[]): GradeComponent | null {
  if (!isPlainObject(raw)) {
    errors.push(`${prefix} không đúng định dạng đối tượng.`);
    return null;
  }

  let valid = true;
  if (!isNonEmptyString(raw.id)) {
    errors.push(`${prefix}: thiếu id hợp lệ.`);
    valid = false;
  }
  if (!isNonEmptyString(raw.name)) {
    errors.push(`${prefix}: tên thành phần không được để trống.`);
    valid = false;
  }
  if (!isFiniteNumber(raw.weightPercent) || raw.weightPercent < 0 || raw.weightPercent > 100) {
    errors.push(`${prefix}: trọng số phải nằm trong khoảng 0 đến 100%.`);
    valid = false;
  }
  if (raw.score !== null && (!isFiniteNumber(raw.score) || raw.score < 0 || raw.score > 10)) {
    errors.push(`${prefix}: điểm thành phần phải là null hoặc số từ 0 đến 10.`);
    valid = false;
  }

  if (!valid) {
    return null;
  }

  return {
    id: raw.id as string,
    name: raw.name as string,
    weightPercent: raw.weightPercent as number,
    score: raw.score as number | null,
  };
}

function parseCourse(raw: unknown, prefix: string, errors: string[]): Course | null {
  if (!isPlainObject(raw)) {
    errors.push(`${prefix} không đúng định dạng đối tượng.`);
    return null;
  }

  let valid = true;
  if (!isNonEmptyString(raw.id)) {
    errors.push(`${prefix}: thiếu id hợp lệ.`);
    valid = false;
  }
  if (!isNonEmptyString(raw.name)) {
    errors.push(`${prefix}: tên môn học không được để trống.`);
    valid = false;
  }
  if (raw.code !== undefined && typeof raw.code !== 'string') {
    errors.push(`${prefix}: mã môn học (code) phải là chuỗi.`);
    valid = false;
  }
  if (raw.retakeGroupId !== undefined && typeof raw.retakeGroupId !== 'string') {
    errors.push(`${prefix}: mã nhóm học lại (retakeGroupId) phải là chuỗi.`);
    valid = false;
  }
  if (!isFiniteNumber(raw.credits) || raw.credits <= 0) {
    errors.push(`${prefix}: số tín chỉ phải lớn hơn 0.`);
    valid = false;
  }
  if (typeof raw.status !== 'string' || !VALID_COURSE_STATUSES.has(raw.status as CourseStatus)) {
    errors.push(`${prefix}: trạng thái môn học không hợp lệ.`);
    valid = false;
  }
  if (!Array.isArray(raw.components)) {
    errors.push(`${prefix}: danh sách thành phần điểm phải là mảng.`);
    valid = false;
  }

  if (!valid) {
    return null;
  }

  const startErrorCount = errors.length;
  const components: GradeComponent[] = [];
  (raw.components as unknown[]).forEach((compRaw, index) => {
    const comp = parseComponent(compRaw, `${prefix} → Thành phần #${index + 1}`, errors);
    if (comp) {
      components.push(comp);
    }
  });

  if (errors.length > startErrorCount) {
    return null;
  }

  const course: Course = {
    id: raw.id as string,
    name: raw.name as string,
    credits: raw.credits as number,
    status: raw.status as CourseStatus,
    components,
  };
  if (typeof raw.code === 'string') {
    course.code = raw.code;
  }
  if (typeof raw.retakeGroupId === 'string') {
    course.retakeGroupId = raw.retakeGroupId;
  }
  return course;
}

function parseSemester(raw: unknown, prefix: string, errors: string[]): Semester | null {
  if (!isPlainObject(raw)) {
    errors.push(`${prefix} không đúng định dạng đối tượng.`);
    return null;
  }

  let valid = true;
  if (!isNonEmptyString(raw.id)) {
    errors.push(`${prefix}: thiếu id hợp lệ.`);
    valid = false;
  }
  if (!isNonEmptyString(raw.name)) {
    errors.push(`${prefix}: tên học kỳ không được để trống.`);
    valid = false;
  }
  if (!isFiniteNumber(raw.order)) {
    errors.push(`${prefix}: thứ tự học kỳ (order) không hợp lệ.`);
    valid = false;
  }
  if (!Array.isArray(raw.courses)) {
    errors.push(`${prefix}: danh sách môn học phải là mảng.`);
    valid = false;
  }

  if (!valid) {
    return null;
  }

  const startErrorCount = errors.length;
  const courses: Course[] = [];
  (raw.courses as unknown[]).forEach((courseRaw, index) => {
    const course = parseCourse(courseRaw, `${prefix} → Môn #${index + 1}`, errors);
    if (course) {
      courses.push(course);
    }
  });

  if (errors.length > startErrorCount) {
    return null;
  }

  return {
    id: raw.id as string,
    name: raw.name as string,
    order: raw.order as number,
    courses,
  };
}

function parseProfile(raw: unknown, prefix: string, errors: string[]): Profile | null {
  if (!isPlainObject(raw)) {
    errors.push(`${prefix} không đúng định dạng đối tượng.`);
    return null;
  }

  let valid = true;
  if (!isNonEmptyString(raw.id)) {
    errors.push(`${prefix}: thiếu id hồ sơ hợp lệ.`);
    valid = false;
  }
  if (!isNonEmptyString(raw.name)) {
    errors.push(`${prefix}: tên hồ sơ không được để trống.`);
    valid = false;
  }
  if (!isNonEmptyString(raw.updatedAt) || Number.isNaN(Date.parse(raw.updatedAt))) {
    errors.push(`${prefix}: thời gian cập nhật (updatedAt) không hợp lệ.`);
    valid = false;
  }

  if (!isPlainObject(raw.settings)) {
    errors.push(`${prefix}: thiếu cấu hình settings hợp lệ.`);
    valid = false;
  } else {
    if (
      typeof raw.settings.roundingMode !== 'string' ||
      !VALID_ROUNDING_MODES.has(raw.settings.roundingMode as RoundingMode)
    ) {
      errors.push(`${prefix}: chế độ làm tròn (roundingMode) không hợp lệ.`);
      valid = false;
    }
    if (
      typeof raw.settings.retakePolicy !== 'string' ||
      !VALID_RETAKE_POLICIES.has(raw.settings.retakePolicy as RetakePolicy)
    ) {
      errors.push(`${prefix}: chính sách học lại (retakePolicy) không hợp lệ.`);
      valid = false;
    }
  }

  if (!Array.isArray(raw.gradingScale)) {
    errors.push(`${prefix}: thang điểm (gradingScale) phải là mảng.`);
    valid = false;
  } else {
    const scaleValidation = validateGradingScale(raw.gradingScale as GradeScaleTier[]);
    if (!scaleValidation.valid) {
      scaleValidation.errors.forEach((err) => errors.push(`${prefix}: ${err}`));
      valid = false;
    }
  }

  if (!Array.isArray(raw.semesters)) {
    errors.push(`${prefix}: danh sách học kỳ (semesters) phải là mảng.`);
    valid = false;
  }

  if (!valid) {
    return null;
  }

  const startErrorCount = errors.length;
  const semesters: Semester[] = [];
  (raw.semesters as unknown[]).forEach((semRaw, index) => {
    const semester = parseSemester(semRaw, `${prefix} → Học kỳ #${index + 1}`, errors);
    if (semester) {
      semesters.push(semester);
    }
  });

  if (errors.length > startErrorCount) {
    return null;
  }

  return sanitizeProfile({
    id: raw.id as string,
    name: raw.name as string,
    updatedAt: raw.updatedAt as string,
    settings: {
      roundingMode: (raw.settings as Record<string, unknown>).roundingMode as RoundingMode,
      retakePolicy: (raw.settings as Record<string, unknown>).retakePolicy as RetakePolicy,
    },
    gradingScale: raw.gradingScale as GradeScaleTier[],
    semesters,
  });
}

function parseWorkspace(raw: unknown, errors: string[]): AppWorkspace | null {
  if (!isPlainObject(raw)) {
    errors.push('Dữ liệu workspace không đúng định dạng đối tượng.');
    return null;
  }

  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    errors.push('Phiên bản schema workspace không được hỗ trợ (yêu cầu schemaVersion = 1).');
    return null;
  }

  if (!isNonEmptyString(raw.activeProfileId)) {
    errors.push('Thiếu activeProfileId hợp lệ trong workspace.');
    return null;
  }

  if (!Array.isArray(raw.profiles) || raw.profiles.length === 0) {
    errors.push('Workspace phải chứa ít nhất một hồ sơ hợp lệ.');
    return null;
  }

  const profiles: Profile[] = [];
  const seenProfileIds = new Set<string>();

  raw.profiles.forEach((profileRaw, index) => {
    const profile = parseProfile(profileRaw, `Hồ sơ #${index + 1}`, errors);
    if (profile) {
      if (seenProfileIds.has(profile.id)) {
        errors.push(`Hồ sơ #${index + 1}: mã định danh '${profile.id}' bị trùng lặp.`);
      } else {
        seenProfileIds.add(profile.id);
        profiles.push(profile);
      }
    }
  });

  if (errors.length > 0) {
    return null;
  }

  if (!seenProfileIds.has(raw.activeProfileId)) {
    errors.push('activeProfileId không khớp với bất kỳ hồ sơ nào trong workspace.');
    return null;
  }

  return {
    schemaVersion: 1,
    activeProfileId: raw.activeProfileId,
    profiles,
  };
}

/**
 * Parses and strictly validates an untrusted JSON string representing either a single Profile export
 * or an AppWorkspace export/snapshot, stripping all unknown fields and rejecting prototype-pollution keys.
 */
export function validateImportedPayload(rawJson: string): ImportValidationResult {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, errors: ['Nội dung JSON không được để trống.'] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, errors: ['Chuỗi JSON không hợp lệ, không thể phân tích cú pháp.'] };
  }

  if (hasDangerousKey(parsed)) {
    return {
      ok: false,
      errors: ['Dữ liệu JSON chứa khóa bị cấm (__proto__, constructor hoặc prototype).'],
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, errors: ['Dữ liệu JSON gốc phải là một đối tượng (object).'] };
  }

  if (parsed.schemaVersion !== 1) {
    return {
      ok: false,
      errors: ['Thiếu hoặc không hỗ trợ schemaVersion (chỉ hỗ trợ schemaVersion = 1).'],
    };
  }

  const errors: string[] = [];

  if (parsed.kind === 'profile') {
    const profile = parseProfile(parsed.profile, 'Hồ sơ', errors);
    if (!profile || errors.length > 0) {
      return { ok: false, errors };
    }
    return { ok: true, kind: 'profile', profile };
  }

  if (parsed.kind === 'workspace') {
    const workspace = parseWorkspace(parsed.workspace, errors);
    if (!workspace || errors.length > 0) {
      return { ok: false, errors };
    }
    return { ok: true, kind: 'workspace', workspace };
  }

  if (parsed.kind !== undefined) {
    return {
      ok: false,
      errors: ['Loại dữ liệu (kind) không hợp lệ, chỉ hỗ trợ "profile" hoặc "workspace".'],
    };
  }

  if ('activeProfileId' in parsed || 'profiles' in parsed) {
    const workspace = parseWorkspace(parsed, errors);
    if (!workspace || errors.length > 0) {
      return { ok: false, errors };
    }
    return { ok: true, kind: 'workspace', workspace };
  }

  return {
    ok: false,
    errors: ['Không nhận diện được cấu trúc dữ liệu nhập (thiếu kind hoặc workspace).'],
  };
}
