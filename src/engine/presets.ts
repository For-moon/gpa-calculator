import type { GradeScaleTier, Profile, Semester } from './types';

export type ComponentTemplate = {
  id: string;
  label: string;
  components: Array<{ name: string; weightPercent: number }>;
};

export const DEFAULT_SCALE_VN_STANDARD: GradeScaleTier[] = [
  { id: 'tier-std-a', minScore10: 8.5, letter: 'A', gpa4: 4.0 },
  { id: 'tier-std-b-plus', minScore10: 8.0, letter: 'B+', gpa4: 3.5 },
  { id: 'tier-std-b', minScore10: 7.0, letter: 'B', gpa4: 3.0 },
  { id: 'tier-std-c-plus', minScore10: 6.5, letter: 'C+', gpa4: 2.5 },
  { id: 'tier-std-c', minScore10: 5.5, letter: 'C', gpa4: 2.0 },
  { id: 'tier-std-d-plus', minScore10: 5.0, letter: 'D+', gpa4: 1.5 },
  { id: 'tier-std-d', minScore10: 4.0, letter: 'D', gpa4: 1.0 },
  { id: 'tier-std-f', minScore10: 0, letter: 'F', gpa4: 0.0 },
];

export const DEFAULT_SCALE_VN_A_PLUS: GradeScaleTier[] = [
  { id: 'tier-aplus-a-plus', minScore10: 9.0, letter: 'A+', gpa4: 4.0 },
  { id: 'tier-aplus-a', minScore10: 8.5, letter: 'A', gpa4: 3.7 },
  { id: 'tier-aplus-b-plus', minScore10: 8.0, letter: 'B+', gpa4: 3.5 },
  { id: 'tier-aplus-b', minScore10: 7.0, letter: 'B', gpa4: 3.0 },
  { id: 'tier-aplus-c-plus', minScore10: 6.5, letter: 'C+', gpa4: 2.5 },
  { id: 'tier-aplus-c', minScore10: 5.5, letter: 'C', gpa4: 2.0 },
  { id: 'tier-aplus-d-plus', minScore10: 5.0, letter: 'D+', gpa4: 1.5 },
  { id: 'tier-aplus-d', minScore10: 4.0, letter: 'D', gpa4: 1.0 },
  { id: 'tier-aplus-f', minScore10: 0, letter: 'F', gpa4: 0.0 },
];

export const COMPONENT_TEMPLATES: ComponentTemplate[] = [
  {
    id: 'tpl-10-30-60',
    label: '10/30/60',
    components: [
      { name: 'Chuyên cần', weightPercent: 10 },
      { name: 'Giữa kỳ', weightPercent: 30 },
      { name: 'Cuối kỳ', weightPercent: 60 },
    ],
  },
  {
    id: 'tpl-20-30-50',
    label: '20/30/50',
    components: [
      { name: 'Chuyên cần / Bài tập', weightPercent: 20 },
      { name: 'Giữa kỳ', weightPercent: 30 },
      { name: 'Cuối kỳ', weightPercent: 50 },
    ],
  },
  {
    id: 'tpl-100',
    label: '100% cuối kỳ',
    components: [{ name: 'Cuối kỳ', weightPercent: 100 }],
  },
];

let fallbackIdCounter = 0;

function createId(prefix: string): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter}`;
}

export function cloneGradingScale(scale: GradeScaleTier[]): GradeScaleTier[] {
  return scale.map((tier) => ({ ...tier }));
}

export function createDefaultProfile(name?: string): Profile {
  const resolvedName = name?.trim() || 'Hồ sơ của tôi';
  return {
    id: createId('profile'),
    name: resolvedName,
    updatedAt: new Date().toISOString(),
    settings: {
      roundingMode: '1_decimal',
      retakePolicy: 'highest',
    },
    gradingScale: cloneGradingScale(DEFAULT_SCALE_VN_STANDARD),
    semesters: [],
  };
}

export function createSampleSemesters(): Semester[] {
  const retakePhilosophyGroupId = createId('retake');

  return [
    {
      id: createId('sem'),
      name: 'Học kỳ 1 · 2024–2025',
      order: 0,
      courses: [
        {
          id: createId('course'),
          name: 'Giải tích 1',
          code: 'MI1111',
          credits: 4,
          status: 'completed',
          components: [
            { id: createId('comp'), name: 'Chuyên cần', weightPercent: 10, score: 9.0 },
            { id: createId('comp'), name: 'Giữa kỳ', weightPercent: 30, score: 8.0 },
            { id: createId('comp'), name: 'Cuối kỳ', weightPercent: 60, score: 8.5 },
          ],
        },
        {
          id: createId('course'),
          name: 'Tin học đại cương',
          code: 'IT1110',
          credits: 4,
          status: 'completed',
          components: [
            { id: createId('comp'), name: 'Chuyên cần / Bài tập', weightPercent: 20, score: 9.5 },
            { id: createId('comp'), name: 'Giữa kỳ', weightPercent: 30, score: 8.5 },
            { id: createId('comp'), name: 'Cuối kỳ', weightPercent: 50, score: 9.0 },
          ],
        },
        {
          id: createId('course'),
          name: 'Triết học Mác - Lênin',
          code: 'SS1110',
          retakeGroupId: retakePhilosophyGroupId,
          credits: 3,
          status: 'completed',
          components: [
            { id: createId('comp'), name: 'Chuyên cần', weightPercent: 10, score: 8.0 },
            { id: createId('comp'), name: 'Giữa kỳ', weightPercent: 30, score: 6.0 },
            { id: createId('comp'), name: 'Cuối kỳ', weightPercent: 60, score: 5.5 },
          ],
        },
        {
          id: createId('course'),
          name: 'Giáo dục thể chất 1',
          code: 'PE1014',
          credits: 1,
          status: 'excluded',
          components: [
            { id: createId('comp'), name: 'Cuối kỳ', weightPercent: 100, score: 8.0 },
          ],
        },
      ],
    },
    {
      id: createId('sem'),
      name: 'Học kỳ 2 · 2024–2025',
      order: 1,
      courses: [
        {
          id: createId('course'),
          name: 'Cấu trúc dữ liệu & Giải thuật',
          code: 'IT3011',
          credits: 3,
          status: 'in_progress',
          components: [
            { id: createId('comp'), name: 'Chuyên cần', weightPercent: 10, score: 9.0 },
            { id: createId('comp'), name: 'Giữa kỳ', weightPercent: 30, score: 7.5 },
            { id: createId('comp'), name: 'Cuối kỳ', weightPercent: 60, score: null },
          ],
        },
        {
          id: createId('course'),
          name: 'Cơ sở dữ liệu',
          code: 'IT3090',
          credits: 3,
          status: 'in_progress',
          components: [
            { id: createId('comp'), name: 'Chuyên cần / Bài tập', weightPercent: 20, score: 9.0 },
            { id: createId('comp'), name: 'Giữa kỳ', weightPercent: 30, score: 8.5 },
            { id: createId('comp'), name: 'Cuối kỳ', weightPercent: 50, score: 8.5 },
          ],
        },
        {
          id: createId('course'),
          name: 'Triết học Mác - Lênin (Học lại)',
          code: 'SS1110',
          retakeGroupId: retakePhilosophyGroupId,
          credits: 3,
          status: 'in_progress',
          components: [
            { id: createId('comp'), name: 'Chuyên cần', weightPercent: 10, score: 9.0 },
            { id: createId('comp'), name: 'Giữa kỳ', weightPercent: 30, score: 8.0 },
            { id: createId('comp'), name: 'Cuối kỳ', weightPercent: 60, score: null },
          ],
        },
      ],
    },
  ];
}
