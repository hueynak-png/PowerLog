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
    name: 'Adam Powerlifting',
    type: 'powerbuilding',
    goal: '33 周中高级力量举/增肌大周期（Block A–H），包含竞赛顶组与退阶组、定期块末减载与赛前冲峰。',
    source: 'imported_excel',
    durationWeeks: 33,
    includesDeload: true,
    description: '33 周中高级力量举大周期（Block A–H），含竞赛顶组与退阶、定期块末减载与赛前冲峰。',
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
    const existing = await db.getFirstAsync<{ id: string; name: string }>(
      'SELECT id, name FROM programs WHERE id = ? LIMIT 1',
      [program.id],
    );
    if (existing) {
      if (existing.name !== program.name) {
        await db.runAsync(
          'UPDATE programs SET name = ?, goal = ?, description = ? WHERE id = ?',
          [program.name, program.goal, program.description, program.id],
        );
      }
      continue;
    }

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
