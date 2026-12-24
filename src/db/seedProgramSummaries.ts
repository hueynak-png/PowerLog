import type { PowerLogDatabase } from './types';

import { isOwnerUser } from '@/src/lib/storageNamespace';

const CREATED_AT = '2026-05-26T00:00:00.000Z';

interface ProgramSummary {
  id: string;
  name: string;
  type: string;
  goal: string;
  source: string;
  durationWeeks: number;
  includesDeload: boolean;
  description: string;
  templateKey?: string;
  instantiationStrategy?: string;
  requiresInstantiation?: boolean;
}

const PROGRAM_SUMMARIES: ProgramSummary[] = [
  {
    id: 'seed-program-brad-full-cycle',
    name: "Brad Excel 大周期",
    type: 'powerbuilding',
    goal: '导入 Brad 风格的力量举/增肌周期，包含竞赛动作、变式、辅助训练、RPE 递增及减载。',
    source: 'imported_excel',
    durationWeeks: 33,
    includesDeload: true,
    description: '从 Brad Program.xlsx 中 33 个非 PR 训练周表确定性导入。PR Tracker 已被有意忽略。',
    templateKey: 'brad_33_week_full_cycle',
    instantiationStrategy: 'preserve_structure_recalculate_loads',
    requiresInstantiation: true,
  },
];

export const seedProgramSummaries = async (
  db: PowerLogDatabase,
  options?: { includeOwnerPrograms?: boolean },
): Promise<void> => {
  if (!(options?.includeOwnerPrograms ?? isOwnerUser())) {
    return;
  }

  for (const program of PROGRAM_SUMMARIES) {
    const existing = await db.getFirstAsync<{ id: string }>('SELECT id FROM programs WHERE id = ? LIMIT 1', [program.id]);
    if (existing) continue;

    await db.runAsync(
      `INSERT INTO programs (id, name, type, goal, source, duration_weeks, includes_deload, description, template_key, instantiation_strategy, requires_instantiation, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        program.id,
        program.name,
        program.type,
        program.goal,
        program.source,
        program.durationWeeks,
        program.includesDeload ? 1 : 0,
        program.description,
        program.templateKey ?? null,
        program.instantiationStrategy ?? null,
        program.requiresInstantiation ? 1 : 0,
        CREATED_AT,
      ],
    );
  }
};
