export type RoundingMode = '1_decimal' | '2_decimals' | 'none';

export type RetakePolicy = 'highest' | 'latest';

export type CourseStatus = 'completed' | 'in_progress' | 'excluded';

export type GradeComponent = {
  id: string;
  name: string;
  weightPercent: number;
  score: number | null;
};

export type Course = {
  id: string;
  name: string;
  code?: string;
  retakeGroupId?: string;
  credits: number;
  status: CourseStatus;
  components: GradeComponent[];
};

export type Semester = {
  id: string;
  name: string;
  order: number;
  courses: Course[];
};

export type GradeScaleTier = {
  id: string;
  minScore10: number;
  letter: string;
  gpa4: number;
};

export type ProfileSettings = {
  roundingMode: RoundingMode;
  retakePolicy: RetakePolicy;
};

export type Profile = {
  id: string;
  name: string;
  updatedAt: string;
  settings: ProfileSettings;
  gradingScale: GradeScaleTier[];
  semesters: Semester[];
};

export type AppWorkspace = {
  schemaVersion: 1;
  activeProfileId: string;
  profiles: Profile[];
};

export type CourseEvaluation = {
  courseId: string;
  state: 'graded' | 'incomplete' | 'weight_invalid';
  weightSum: number;
  rawScore10: number | null;
  effectiveScore10: number | null;
  tier: GradeScaleTier | null;
  gpa4: number | null;
  letter: string | null;
  earnedPoints10: number;
  remainingWeight: number;
};

export type GpaSummary = {
  gpa4: number | null;
  gpa10: number | null;
  countedCredits: number;
  courseCount: number;
};

export type ReverseTargetRow = {
  tier: GradeScaleTier;
  requiredScore: number | null;
  rawRequired: number;
  status: 'guaranteed' | 'achievable' | 'impossible';
};

export type TargetGpaInput = {
  scope: 'cumulative' | 'semester';
  semesterId?: string;
  targetGpa4: number;
  remainingMode: 'incomplete_courses' | 'custom_credits';
  customCredits?: number;
  customBaseline?: 'projected' | 'official';
};

export type TargetGpaResult = {
  status:
    | 'already_met'
    | 'achievable'
    | 'impossible'
    | 'no_remaining_credits'
    | 'invalid_target';
  requiredGpa4: number | null;
  minEquivalentTier: GradeScaleTier | null;
  maxAchievableGpa4: number | null;
  baselineGpa4: number | null;
  baselineCredits: number;
  remainingCredits: number;
};

export type ValidationResult = {
  valid: boolean;
  errors: string[];
};
