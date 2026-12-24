import { describe, expect, it } from 'vitest';
import { deviceKey, protectedDeviceKey, readDeviceValueStrict } from '../../lib/sync/deviceStorage';
import { prepareUnlockedTestArchive } from '../../../tests/secureVaultFixture';
import {
  clearExerciseDraft,
  persistExerciseDraft,
  readExerciseDraftImage,
  type ExerciseDraft,
} from './exerciseDraft';

const draft: ExerciseDraft = {
  name: 'Panca privata',
  notes: 'Nota account A',
  trackingType: 'weight_reps',
  selectedMuscles: [],
  secondaryMuscles: [],
  isBodyweight: false,
  equipmentWeight: '20',
};

describe('guest exercise draft storage', () => {
  it('preserves a legacy exercise draft instead of promoting it', () => {
    const owner = 'guest';
    const key = deviceKey('draft_exercise', owner);
    const raw = JSON.stringify(draft);
    localStorage.setItem(key, raw);
    expect(() => readExerciseDraftImage(owner).draft).toThrow('Archivio locale cifrato non valido');
    expect(() => persistExerciseDraft({ ...draft, notes: 'Changed' }, owner)).toThrow('Archivio locale cifrato non valido');
    expect(() => clearExerciseDraft(owner)).toThrow('Archivio locale cifrato non valido');
    expect(localStorage.getItem(key)).toBe(raw);
  });

  it.each([
    ['invalid tracking type', { ...draft, trackingType: 'invalid' }],
    ['invalid muscle list', { ...draft, selectedMuscles: 'not-an-array' }],
    ['invalid weight type', { ...draft, equipmentWeight: 5 }],
  ])('preserves malformed authenticated %s rather than rewriting its ciphertext', async (_reason, badDraft) => {
    const owner = 'guest';
    await prepareUnlockedTestArchive(owner);
    const { writeWorkoutRecoveryDraft } = await import('../../lib/sync/workoutRecoveryDraft');
    writeWorkoutRecoveryDraft('draft_exercise', owner, badDraft);
    const key = protectedDeviceKey('draft_exercise', owner);
    const original = localStorage.getItem(key);
    expect(original).toMatch(/^tlb-sealed:v1:/);
    expect(() => readExerciseDraftImage(owner).draft).toThrow('Bozza esercizio non valida');
    expect(() => persistExerciseDraft(draft, owner)).toThrow('Bozza esercizio non valida');
    expect(() => clearExerciseDraft(owner)).toThrow('Bozza esercizio non valida');
    expect(localStorage.getItem(key)).toBe(original);
  });

  it('round-trips a draft through the sealed guest vault without a plaintext key', async () => {
    const owner = 'guest';
    await prepareUnlockedTestArchive(owner);
    persistExerciseDraft(draft, owner);
    expect(readExerciseDraftImage(owner).draft).toMatchObject(draft);
    expect(readDeviceValueStrict('draft_exercise', owner)).toBe(JSON.stringify(draft));
    expect(localStorage.getItem(protectedDeviceKey('draft_exercise', owner))).toMatch(/^tlb-sealed:v1:/);
    expect(localStorage.getItem(deviceKey('draft_exercise', owner))).toBeNull();
    clearExerciseDraft(owner);
    expect(readExerciseDraftImage(owner).draft).toBeNull();
    expect(localStorage.getItem(protectedDeviceKey('draft_exercise', owner))).toBeNull();
  });
});
