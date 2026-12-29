export type MuscleRecoveryStatus = 'recovered' | 'recovering' | 'fatigued';

export interface MuscleSetLogEntry {
  date: string;
  completedAtIso?: string | null;
  exerciseNameEn: string;
  exerciseNameZh: string;
  muscleGroups: string[];
  rpe?: number | null;
  reps?: number | null;
  weight?: number | null;
}

export interface MuscleContribution {
  exerciseNameEn: string;
  exerciseNameZh: string;
  effectiveSets: number;
  lastDate: string;
}

export interface MuscleRecoveryEntry {
  muscleGroup: string;
  recoveryPct: number;
  status: MuscleRecoveryStatus;
  hoursSinceTrained: number | null;
  effectiveSets7d: number;
  contributions: MuscleContribution[];
}

export const MAJOR_MUSCLE_GROUPS = [
  'Chest',
  'Back',
  'Shoulders',
  'Biceps',
  'Triceps',
  'Quads',
  'Hamstrings',
  'Glutes',
  'Calves',
  'Abs',
] as const;

export type MajorMuscleGroup = (typeof MAJOR_MUSCLE_GROUPS)[number];

const GROUP_ORDER = new Map<string, number>(
  MAJOR_MUSCLE_GROUPS.map((group, idx) => [group, idx]),
);

const RECOVERY_HALF_LIFE_HOURS: Record<MajorMuscleGroup, number> = {
  Quads: 32,
  Back: 32,
  Hamstrings: 32,
  Glutes: 32,
  Chest: 28,
  Shoulders: 22,
  Biceps: 22,
  Triceps: 22,
  Calves: 22,
  Abs: 22,
};

const WINDOW_HOURS = 7 * 24;
const FATIGUE_SCALE = 7.5;
const MIN_RECOVERY_PCT = 10;
const MAX_RECOVERY_PCT = 100;

export const normalizeMajorMuscleGroup = (raw: string): string | null => {
  const key = raw.trim().toLowerCase().replace(/\s+/g, '_');
  switch (key) {
    case 'chest':
      return 'Chest';
    case 'back':
    case 'lats':
    case 'upper_back':
    case 'lower_back':
    case 'traps':
      return 'Back';
    case 'shoulders':
    case 'front_delt':
    case 'side_delt':
    case 'rear_delt':
    case 'delts':
      return 'Shoulders';
    case 'biceps':
    case 'forearms':
      return 'Biceps';
    case 'triceps':
      return 'Triceps';
    case 'quads':
      return 'Quads';
    case 'hamstrings':
      return 'Hamstrings';
    case 'glutes':
      return 'Glutes';
    case 'calves':
      return 'Calves';
    case 'abs':
    case 'core':
      return 'Abs';
    default:
      return null;
  }
};

function getRpeMultiplier(rpe: number | null | undefined): number {
  if (rpe == null || !Number.isFinite(rpe)) {
    return 1.0;
  }
  if (rpe >= 9) return 1.35;
  if (rpe >= 8) return 1.15;
  if (rpe >= 7) return 1.0;
  return 0.85;
}

function parseEntryTimestampMs(entry: MuscleSetLogEntry): number | null {
  if (entry.completedAtIso) {
    const parsed = Date.parse(entry.completedAtIso);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  if (entry.date) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(entry.date.trim());
    if (match) {
      const localNoon = new Date(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        12,
        0,
        0,
        0,
      );
      const ms = localNoon.getTime();
      if (Number.isFinite(ms)) {
        return ms;
      }
    }
    const fallback = Date.parse(`${entry.date}T12:00:00`);
    if (Number.isFinite(fallback)) {
      return fallback;
    }
  }
  return null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function classifyRecoveryStatus(recoveryPct: number): MuscleRecoveryStatus {
  if (recoveryPct >= 80) return 'recovered';
  if (recoveryPct >= 55) return 'recovering';
  return 'fatigued';
}

interface MuscleAccumulator {
  remainingFatigue: number;
  effectiveSets7d: number;
  minHoursSinceTrained: number | null;
  contributions: Map<
    string,
    {
      exerciseNameEn: string;
      exerciseNameZh: string;
      effectiveSets: number;
      lastDate: string;
    }
  >;
}

/**
 * Pure sports-science time-decay muscle recovery & fatigue estimator.
 *
 * - Primary muscle group (`index === 0`) receives 1.0 set credit; secondary groups receive 0.5.
 * - Each set contributes `credit * rpeMultiplier` fatigue that decays exponentially by muscle half-life.
 * - Returns all major muscle groups sorted by lowest `recoveryPct` (most fatigued) first.
 */
export function computeMuscleRecovery(
  entries: MuscleSetLogEntry[],
  nowMs: number = Date.now(),
): MuscleRecoveryEntry[] {
  const accumulators = new Map<string, MuscleAccumulator>();
  for (const group of MAJOR_MUSCLE_GROUPS) {
    accumulators.set(group, {
      remainingFatigue: 0,
      effectiveSets7d: 0,
      minHoursSinceTrained: null,
      contributions: new Map(),
    });
  }

  for (const entry of entries) {
    if (!Array.isArray(entry.muscleGroups) || entry.muscleGroups.length === 0) {
      continue;
    }
    const entryMs = parseEntryTimestampMs(entry);
    if (entryMs === null) {
      continue;
    }

    const hoursElapsed = Math.max(0, (nowMs - entryMs) / (1000 * 60 * 60));
    if (hoursElapsed > WINDOW_HOURS) {
      continue;
    }

    const setCredits = new Map<MajorMuscleGroup, number>();
    for (let i = 0; i < entry.muscleGroups.length; i++) {
      const normalized = normalizeMajorMuscleGroup(String(entry.muscleGroups[i])) as
        | MajorMuscleGroup
        | null;
      if (!normalized) {
        continue;
      }
      const credit = i === 0 ? 1.0 : 0.5;
      const existing = setCredits.get(normalized) ?? 0;
      if (credit > existing) {
        setCredits.set(normalized, credit);
      }
    }

    if (setCredits.size === 0) {
      continue;
    }

    const rpeMult = getRpeMultiplier(entry.rpe);
    const contribKey = `${entry.exerciseNameEn}::${entry.exerciseNameZh}`;

    for (const [muscleGroup, credit] of setCredits.entries()) {
      const acc = accumulators.get(muscleGroup);
      if (!acc) continue;

      const halfLife = RECOVERY_HALF_LIFE_HOURS[muscleGroup] ?? 32;
      const decayedFatigue = credit * rpeMult * Math.pow(0.5, hoursElapsed / halfLife);

      acc.remainingFatigue += decayedFatigue;
      acc.effectiveSets7d += credit;
      if (acc.minHoursSinceTrained === null || hoursElapsed < acc.minHoursSinceTrained) {
        acc.minHoursSinceTrained = hoursElapsed;
      }

      const existingContrib = acc.contributions.get(contribKey);
      if (!existingContrib) {
        acc.contributions.set(contribKey, {
          exerciseNameEn: entry.exerciseNameEn,
          exerciseNameZh: entry.exerciseNameZh,
          effectiveSets: credit,
          lastDate: entry.date,
        });
      } else {
        existingContrib.effectiveSets += credit;
        if (entry.date > existingContrib.lastDate) {
          existingContrib.lastDate = entry.date;
        }
      }
    }
  }

  const results: MuscleRecoveryEntry[] = [];
  for (const group of MAJOR_MUSCLE_GROUPS) {
    const acc = accumulators.get(group)!;
    const isUntrained = acc.effectiveSets7d <= 0;
    const recoveryPct = isUntrained
      ? MAX_RECOVERY_PCT
      : Math.round(
          clamp(
            MAX_RECOVERY_PCT - acc.remainingFatigue * FATIGUE_SCALE,
            MIN_RECOVERY_PCT,
            MAX_RECOVERY_PCT,
          ),
        );
    const status = classifyRecoveryStatus(recoveryPct);
    const hoursSinceTrained =
      acc.minHoursSinceTrained === null ? null : round1(acc.minHoursSinceTrained);

    const contributions: MuscleContribution[] = Array.from(acc.contributions.values())
      .map((item) => ({
        ...item,
        effectiveSets: round1(item.effectiveSets),
      }))
      .sort((a, b) => {
        if (b.effectiveSets !== a.effectiveSets) return b.effectiveSets - a.effectiveSets;
        return b.lastDate.localeCompare(a.lastDate);
      })
      .slice(0, 5);

    results.push({
      muscleGroup: group,
      recoveryPct,
      status,
      hoursSinceTrained,
      effectiveSets7d: round1(acc.effectiveSets7d),
      contributions,
    });
  }

  return results.sort((a, b) => {
    if (a.recoveryPct !== b.recoveryPct) return a.recoveryPct - b.recoveryPct;
    if (b.effectiveSets7d !== a.effectiveSets7d) return b.effectiveSets7d - a.effectiveSets7d;
    return (GROUP_ORDER.get(a.muscleGroup) ?? 99) - (GROUP_ORDER.get(b.muscleGroup) ?? 99);
  });
}
