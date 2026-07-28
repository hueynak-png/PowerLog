import { describe, expect, it } from '@jest/globals';

import {
  decodeImportedExerciseNotes,
  decodeImportedSetNotes,
  encodeImportedExerciseNotes,
  encodeImportedSetNotes,
} from './importedPlanMetadata';

describe('ChatGPT import metadata compatibility markers', () => {
  it('preserves variation restSeconds and notes across import reload', () => {
    expect(decodeImportedExerciseNotes(encodeImportedExerciseNotes('Paused Squat', 'Two-second pause'))).toEqual({ variation: 'Paused Squat', notes: 'Two-second pause' });
    expect(decodeImportedSetNotes(encodeImportedSetNotes(180, 'Keep bar speed'))).toEqual({ restSeconds: 180, notes: 'Keep bar speed' });
  });

  it('leaves legacy notes without metadata markers readable', () => {
    expect(decodeImportedExerciseNotes('Legacy exercise note')).toEqual({ notes: 'Legacy exercise note' });
    expect(decodeImportedSetNotes('Legacy set note')).toEqual({ notes: 'Legacy set note' });
  });
});
