import { describe, expect, it } from '@jest/globals';

import {
  computeDoubleProgression,
  type DoubleProgressionExposure,
} from '@/src/lib/doubleProgression';

const exposure = (
  date: string,
  sets: DoubleProgressionExposure['sets'],
  hasPain?: boolean,
): DoubleProgressionExposure => ({ date, sets, hasPain });

describe('doubleProgression', () => {
  it('recommends add_load rounded to equipment increment and resets to rep floor when all sets hit ceiling under controlled RPE', () => {
    // Dumbbell under 20kg uses 2kg increment
    const dbRec = computeDoubleProgression({
      exposures: [
        exposure('2026-04-01', [
          { actualWeight: 14, actualReps: 12, actualRpe: 8 },
          { actualWeight: 14, actualReps: 12, actualRpe: 8 },
          { actualWeight: 14, actualReps: 12, actualRpe: 8.5 },
        ]),
      ],
      targetRepRange: '8-12',
      targetRpe: 8,
      equipment: 'dumbbell',
    });

    expect(dbRec).toMatchObject({
      action: 'add_load',
      currentWeight: 14,
      recommendedWeight: 16,
      incrementKg: 2,
      targetRepMin: 8,
      targetRepMax: 12,
      recommendedReps: 8,
      allSetsHitTop: true,
    });

    // Heavy lower-body machine >= 60kg uses 5kg increment
    const machineRec = computeDoubleProgression({
      exposures: [
        exposure('2026-04-01', [
          { actualWeight: 80, actualReps: 10, actualRpe: 8 },
          { actualWeight: 80, actualReps: 10, actualRpe: 8 },
        ]),
      ],
      targetRepRange: '8-10',
      targetRpe: 8,
      equipment: 'machine',
      muscleGroups: ['quads', 'glutes'],
    });

    expect(machineRec).toMatchObject({
      action: 'add_load',
      recommendedWeight: 85,
      incrementKg: 5,
      recommendedReps: 8,
    });
  });

  it('recommends add_reps when working sets clear floor but not all hit the rep ceiling', () => {
    const rec = computeDoubleProgression({
      exposures: [
        // Passed newest-first to verify chronological sorting
        exposure('2026-04-05', [
          { actualWeight: 40, actualReps: 11, actualRpe: 8 },
          { actualWeight: 40, actualReps: 10, actualRpe: 8 },
          { actualWeight: 40, actualReps: 9, actualRpe: 8.5 },
        ]),
        exposure('2026-03-29', [
          { actualWeight: 37.5, actualReps: 12, actualRpe: 8 },
        ]),
      ],
      targetRepRange: '8-12',
      targetRpe: 8,
      equipment: 'cable',
    });

    expect(rec).toMatchObject({
      action: 'add_reps',
      currentWeight: 40,
      recommendedWeight: 40,
      recommendedReps: 10,
      allSetsHitTop: false,
    });
  });

  it('holds load when ceiling is hit at excessive RPE or during deload phase', () => {
    const highRpeRec = computeDoubleProgression({
      exposures: [
        exposure('2026-04-02', [
          { actualWeight: 22.5, actualReps: 12, actualRpe: 9.0 },
          { actualWeight: 22.5, actualReps: 12, actualRpe: 9.0 },
        ]),
      ],
      targetRepRange: '8-12',
      targetRpe: 8,
      equipment: 'dumbbell',
    });

    expect(highRpeRec).toMatchObject({
      action: 'hold',
      currentWeight: 22.5,
      recommendedWeight: 22.5,
    });

    const deloadRec = computeDoubleProgression({
      exposures: [
        exposure('2026-04-02', [
          { actualWeight: 60, actualReps: 12, actualRpe: 7.5 },
          { actualWeight: 60, actualReps: 12, actualRpe: 7.5 },
        ]),
      ],
      targetRepRange: '8-12',
      currentPhase: 'deload',
      equipment: 'barbell',
    });

    expect(deloadRec).toMatchObject({
      action: 'hold',
      recommendedWeight: 60,
      recommendedReps: 8,
    });
  });

  it('reduces load on pain flag, severe floor miss, or RPE >= 9.5', () => {
    const painRec = computeDoubleProgression({
      exposures: [
        exposure(
          '2026-04-03',
          [{ actualWeight: 50, actualReps: 12, actualRpe: 7.5 }],
          true,
        ),
      ],
      targetRepRange: '8-12',
      equipment: 'barbell',
    });

    expect(painRec).toMatchObject({
      action: 'reduce_load',
      currentWeight: 50,
      recommendedWeight: 45,
      recommendedReps: 8,
    });

    const missedFloorRec = computeDoubleProgression({
      exposures: [
        exposure('2026-04-03', [
          { actualWeight: 60, actualReps: 6, actualRpe: 9.5 },
          { actualWeight: 60, actualReps: 5, actualRpe: 9.5 },
        ]),
      ],
      targetRepRange: '8-12',
      equipment: 'barbell',
    });

    expect(missedFloorRec).toMatchObject({
      action: 'reduce_load',
      recommendedWeight: 57.5,
      recommendedReps: 8,
    });
  });

  it('returns hold baseline guidance when no valid exposures exist', () => {
    const emptyRec = computeDoubleProgression({
      exposures: [
        exposure('2026-04-01', [{ actualWeight: 20, actualReps: 10, isWarmup: true }]),
      ],
      targetRepRange: '10-15',
      equipment: 'dumbbell',
    });

    expect(emptyRec).toMatchObject({
      action: 'hold',
      currentWeight: null,
      recommendedWeight: null,
      targetRepMin: 10,
      targetRepMax: 15,
      recommendedReps: 10,
    });
  });
});
