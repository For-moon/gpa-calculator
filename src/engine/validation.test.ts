import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCALE_VN_A_PLUS,
  DEFAULT_SCALE_VN_STANDARD,
  createDefaultProfile,
  createSampleSemesters,
} from './presets';
import type { AppWorkspace, GradeScaleTier, Profile } from './types';
import {
  exportProfileJson,
  exportWorkspaceJson,
  validateGradingScale,
  validateImportedPayload,
} from './validation';

function makeValidProfile(): Profile {
  const profile = createDefaultProfile('Sinh viên A');
  profile.semesters = createSampleSemesters();
  return profile;
}

describe('validateGradingScale', () => {
  it('accepts standard and A+ preset scales', () => {
    expect(validateGradingScale(DEFAULT_SCALE_VN_STANDARD)).toEqual({
      valid: true,
      errors: [],
    });
    expect(validateGradingScale(DEFAULT_SCALE_VN_A_PLUS)).toEqual({
      valid: true,
      errors: [],
    });
  });

  it('accepts valid unsorted scales without mutating input', () => {
    const unsorted: GradeScaleTier[] = [
      { id: 't-f', minScore10: 0, letter: 'F', gpa4: 0 },
      { id: 't-b', minScore10: 7.0, letter: 'B', gpa4: 3.0 },
      { id: 't-a', minScore10: 8.5, letter: 'A', gpa4: 4.0 },
      { id: 't-d', minScore10: 4.0, letter: 'D', gpa4: 1.0 },
    ];
    const snapshot = unsorted.map((t) => ({ ...t }));

    const result = validateGradingScale(unsorted);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(unsorted).toEqual(snapshot);
  });

  it('rejects empty grading scale', () => {
    const result = validateGradingScale([]);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects duplicate minScore10 thresholds', () => {
    const scale: GradeScaleTier[] = [
      { id: 't1', minScore10: 8.5, letter: 'A', gpa4: 4.0 },
      { id: 't2', minScore10: 8.5, letter: 'B+', gpa4: 3.5 },
      { id: 't3', minScore10: 0, letter: 'F', gpa4: 0.0 },
    ];
    const result = validateGradingScale(scale);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects thresholds outside 0..10', () => {
    const tooHigh: GradeScaleTier[] = [
      { id: 't1', minScore10: 10.5, letter: 'S', gpa4: 4.0 },
      { id: 't2', minScore10: 0, letter: 'F', gpa4: 0.0 },
    ];
    const tooLow: GradeScaleTier[] = [
      { id: 't1', minScore10: -0.5, letter: 'F', gpa4: 0.0 },
      { id: 't2', minScore10: 0, letter: 'D', gpa4: 1.0 },
    ];

    expect(validateGradingScale(tooHigh).valid).toBe(false);
    expect(validateGradingScale(tooLow).valid).toBe(false);
  });

  it('rejects scales missing a 0 bottom tier', () => {
    const scale: GradeScaleTier[] = [
      { id: 't1', minScore10: 8.5, letter: 'A', gpa4: 4.0 },
      { id: 't2', minScore10: 4.0, letter: 'D', gpa4: 1.0 },
    ];
    const result = validateGradingScale(scale);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects negative gpa4 and blank letter', () => {
    const negGpa: GradeScaleTier[] = [
      { id: 't1', minScore10: 8.5, letter: 'A', gpa4: 4.0 },
      { id: 't2', minScore10: 0, letter: 'F', gpa4: -0.5 },
    ];
    const blankLetter: GradeScaleTier[] = [
      { id: 't1', minScore10: 8.5, letter: '   ', gpa4: 4.0 },
      { id: 't2', minScore10: 0, letter: 'F', gpa4: 0.0 },
    ];

    expect(validateGradingScale(negGpa).valid).toBe(false);
    expect(validateGradingScale(blankLetter).valid).toBe(false);
  });
});

describe('exportProfileJson and exportWorkspaceJson', () => {
  it('exports single profile envelope and strips extra fields', () => {
    const profile = makeValidProfile() as Profile & { extraLeak?: string };
    profile.extraLeak = 'should-not-export';

    const raw = exportProfileJson(profile);
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.kind).toBe('profile');
    expect(typeof parsed.exportedAt).toBe('string');
    expect((parsed.profile as Record<string, unknown>).extraLeak).toBeUndefined();

    const imported = validateImportedPayload(raw);
    expect(imported.ok).toBe(true);
    if (imported.ok && imported.kind === 'profile') {
      expect(imported.profile.id).toBe(profile.id);
      expect(imported.profile.semesters).toHaveLength(profile.semesters.length);
    }
  });

  it('exports full workspace envelope and strips extra fields', () => {
    const profile = makeValidProfile();
    const workspace = {
      schemaVersion: 1 as const,
      activeProfileId: profile.id,
      profiles: [profile],
      secretField: 'drop-me',
    } as AppWorkspace & { secretField?: string };

    const raw = exportWorkspaceJson(workspace);
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.kind).toBe('workspace');
    expect(typeof parsed.exportedAt).toBe('string');
    expect((parsed.workspace as Record<string, unknown>).secretField).toBeUndefined();

    const imported = validateImportedPayload(raw);
    expect(imported.ok).toBe(true);
    if (imported.ok && imported.kind === 'workspace') {
      expect(imported.workspace.activeProfileId).toBe(profile.id);
      expect(imported.workspace.profiles).toHaveLength(1);
    }
  });
});

describe('validateImportedPayload', () => {
  it('rejects malformed JSON and non-object payloads', () => {
    expect(validateImportedPayload('{bad json').ok).toBe(false);
    expect(validateImportedPayload('null').ok).toBe(false);
    expect(validateImportedPayload('[]').ok).toBe(false);
    expect(validateImportedPayload('"hello"').ok).toBe(false);
  });

  it('rejects missing or unsupported schemaVersion', () => {
    const profile = makeValidProfile();
    const missing = JSON.stringify({ kind: 'profile', profile });
    const wrong = JSON.stringify({ schemaVersion: 2, kind: 'profile', profile });

    expect(validateImportedPayload(missing).ok).toBe(false);
    expect(validateImportedPayload(wrong).ok).toBe(false);
  });

  it('rejects payloads containing __proto__, constructor, or prototype keys', () => {
    const profile = makeValidProfile();
    const protoPayload = `{"schemaVersion":1,"kind":"profile","__proto__":{"polluted":true},"profile":${JSON.stringify(profile)}}`;
    const nestedProtoPayload = `{"schemaVersion":1,"kind":"profile","profile":{"id":"p1","name":"A","updatedAt":"2026-01-01T00:00:00.000Z","settings":{"roundingMode":"1_decimal","retakePolicy":"highest"},"gradingScale":${JSON.stringify(DEFAULT_SCALE_VN_STANDARD)},"semesters":[],"__proto__":{"admin":true}}}`;
    const constructorPayload = `{"schemaVersion":1,"kind":"profile","profile":${JSON.stringify(profile)},"constructor":{"bad":1}}`;

    expect(validateImportedPayload(protoPayload).ok).toBe(false);
    expect(validateImportedPayload(nestedProtoPayload).ok).toBe(false);
    expect(validateImportedPayload(constructorPayload).ok).toBe(false);
  });

  it('rejects invalid credits <= 0, scores outside 0..10, and invalid grading scales', () => {
    const base = makeValidProfile();

    const badCredits = structuredClone(base);
    badCredits.semesters[0].courses[0].credits = 0;
    expect(validateImportedPayload(exportProfileJson(badCredits)).ok).toBe(false);

    const badScore = structuredClone(base);
    badScore.semesters[0].courses[0].components[0].score = 10.5;
    expect(validateImportedPayload(exportProfileJson(badScore)).ok).toBe(false);

    const negativeScore = structuredClone(base);
    negativeScore.semesters[0].courses[0].components[0].score = -1;
    expect(validateImportedPayload(exportProfileJson(negativeScore)).ok).toBe(false);

    const badWeight = structuredClone(base);
    badWeight.semesters[0].courses[0].components[0].weightPercent = 120;
    expect(validateImportedPayload(exportProfileJson(badWeight)).ok).toBe(false);

    const badScale = structuredClone(base);
    badScale.gradingScale = [{ id: 'only-a', minScore10: 8.5, letter: 'A', gpa4: 4.0 }];
    expect(validateImportedPayload(exportProfileJson(badScale)).ok).toBe(false);
  });

  it('accepts direct workspace payload and strips unknown extra fields cleanly', () => {
    const profile = makeValidProfile();
    const raw = JSON.stringify({
      schemaVersion: 1,
      activeProfileId: profile.id,
      unknownRoot: 'strip-me',
      profiles: [
        {
          ...profile,
          extraProfileProp: 123,
          settings: {
            ...profile.settings,
            extraSettingsProp: true,
          },
          gradingScale: profile.gradingScale.map((t) => ({ ...t, extraTierProp: 'x' })),
          semesters: profile.semesters.map((s) => ({
            ...s,
            extraSemProp: 'y',
            courses: s.courses.map((c) => ({
              ...c,
              extraCourseProp: 'z',
              components: c.components.map((comp) => ({
                ...comp,
                extraCompProp: 'w',
              })),
            })),
          })),
        },
      ],
    });

    const res = validateImportedPayload(raw);
    expect(res.ok).toBe(true);
    if (!res.ok || res.kind !== 'workspace') {
      throw new Error('Expected valid workspace payload');
    }

    const sanitized = res.workspace;
    expect((sanitized as Record<string, unknown>).unknownRoot).toBeUndefined();
    const p = sanitized.profiles[0] as Record<string, unknown>;
    expect(p.extraProfileProp).toBeUndefined();
    expect((p.settings as Record<string, unknown>).extraSettingsProp).toBeUndefined();
    expect((sanitized.profiles[0].gradingScale[0] as Record<string, unknown>).extraTierProp).toBeUndefined();
    expect((sanitized.profiles[0].semesters[0] as Record<string, unknown>).extraSemProp).toBeUndefined();
    expect(
      (sanitized.profiles[0].semesters[0].courses[0] as Record<string, unknown>).extraCourseProp,
    ).toBeUndefined();
    expect(
      (sanitized.profiles[0].semesters[0].courses[0].components[0] as Record<string, unknown>)
        .extraCompProp,
    ).toBeUndefined();
  });

  it('rejects workspace when activeProfileId does not match any profile', () => {
    const profile = makeValidProfile();
    const raw = JSON.stringify({
      schemaVersion: 1,
      activeProfileId: 'missing-profile-id',
      profiles: [profile],
    });

    const res = validateImportedPayload(raw);
    expect(res.ok).toBe(false);
  });
});
