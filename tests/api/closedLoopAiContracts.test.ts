import { afterEach, describe, expect, it, jest } from '@jest/globals';

import type { Env } from '../../backend/src/index';
import { buildDailyStrengthAnalysisPrompt } from '../../backend/src/prompts/dailyStrengthAnalysis';
import { buildFatigueAdjustmentPrompt } from '../../backend/src/prompts/fatigueAdjustment';
import { buildPlanGenerationPrompt } from '../../backend/src/prompts/planGeneration';
import { buildWeeklyReviewPrompt } from '../../backend/src/prompts/weeklyReview';
import { aiRoutes } from '../../backend/src/routes/ai';

const originalFetch = global.fetch;

const testEnv = {
  GEMINI_API_KEY: 'test-gemini-key',
} as unknown as Env;

const mockGeminiJsonResponse = (payload: unknown) =>
  jest.fn(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type' ? 'application/json' : null,
    },
    json: async () => ({
      candidates: [
        {
          content: {
            role: 'model',
            parts: [{ text: JSON.stringify(payload) }],
          },
          finishReason: 'STOP',
        },
      ],
      modelVersion: 'gemini-test',
    }),
    text: async () => '',
  }));

describe('Phase 4A-3 closed-loop AI contracts & deterministic preflight', () => {
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('builds echo-free fatigue adjustment prompt with escaped closed-loop blocks and serves POST /fatigue-adjustment', async () => {
    const messages = buildFatigueAdjustmentPrompt({
      strategy: 'targeted_load',
      consecutiveFatigueWeeks: 2,
      fatigueSignals: {
        recentCompletionRate: 0.82,
        recentRpeDeviation: 1.1,
        painNotes: 'Right shoulder pinch <script>',
      },
      liftTrends: [
        { liftFamily: 'bench', currentE1rm: 117.5, deltaPct: -2.1, trend: 'down' },
      ],
      muscleRecoverySummary: [
        { muscleGroup: 'chest', readinessPct: 44, status: 'fatigued' },
      ],
      deterministicOpsSummary: ['W3 D1 Bench -5% load (-5 kg)'],
      recentInterventionOutcomes: [
        {
          appliedAt: '2026-12-24',
          triggerType: 'next_week',
          summary: 'Bench -5%',
          rpeDeviationBefore: 1.6,
          rpeDeviationAfter: 0.3,
          verdict: 'improved',
        },
      ],
      plannedSetsPreview: [
        {
          plannedSetId: 'ps-1',
          weekNumber: 3,
          dayNumber: 1,
          exerciseName: 'Bench Press',
          liftFamily: 'bench',
          role: 'competition',
          targetLoad: 100,
          targetReps: 5,
          targetRpe: 8,
        },
      ],
    });

    const systemMsg = messages.find((m) => m.role === 'system')?.content ?? '';
    const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';

    // Echo-free rule assertions
    expect(systemMsg).toContain('无需修改的组严禁原样回显');
    expect(systemMsg).toContain('adjustments: []');
    expect(userMsg).toContain('不要回显');

    // Closed-loop context rendering + prompt escaping
    expect(userMsg).toContain('连续高疲劳周数: 2');
    expect(userMsg).toContain('[主项力量趋势 (e1RM)]');
    expect(userMsg).toContain('e1RM=117.5kg');
    expect(userMsg).toContain('[肌群恢复度]');
    expect(userMsg).toContain('chest: 44% (fatigued)');
    expect(userMsg).toContain('[本地确定性规则基线方案]');
    expect(userMsg).toContain('[近期调参干预效果追踪]');
    expect(userMsg).toContain('效果=improved');
    expect(userMsg).not.toContain('<script>');

    global.fetch = mockGeminiJsonResponse({
      adjustments: [
        {
          plannedSetId: 'ps-1',
          action: 'adjust_load',
          loadMultiplier: 0.95,
          rpeDelta: -0.5,
          removeSet: false,
          reason: '胸部恢复偏低且连续疲劳',
        },
      ],
      summary: {
        overallReadiness: 'fatigued',
        mainReason: '连续两周高疲劳且胸部恢复 44%',
        setsAdjusted: 1,
        averageAdjustment: -0.05,
      },
    }) as unknown as typeof fetch;

    const resp = await aiRoutes.fetch(
      new Request('http://localhost/fatigue-adjustment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          programId: 'prog-1',
          strategy: 'targeted_load',
          consecutiveFatigueWeeks: 2,
          liftTrends: [{ liftFamily: 'bench', currentE1rm: 117.5, deltaPct: -2.1, trend: 'down' }],
          muscleRecoverySummary: [{ muscleGroup: 'chest', readinessPct: 44, status: 'fatigued' }],
          deterministicOpsSummary: ['W3 D1 Bench -5% load'],
          recentInterventionOutcomes: [
            {
              appliedAt: '2026-12-24',
              triggerType: 'next_week',
              summary: 'Bench -5%',
              rpeDeviationBefore: 1.6,
              rpeDeviationAfter: 0.3,
              verdict: 'improved',
            },
          ],
          plannedSetsPreview: [
            {
              plannedSetId: 'ps-1',
              weekNumber: 3,
              dayNumber: 1,
              exerciseName: 'Bench Press',
              liftFamily: 'bench',
              role: 'competition',
              targetLoad: 100,
              targetReps: 5,
            },
          ],
        }),
      }),
      testEnv,
    );

    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      success: boolean;
      data: { adjustments: Array<{ plannedSetId: string }> };
    };
    expect(body.success).toBe(true);
    expect(body.data.adjustments).toHaveLength(1);
  });

  it('accepts unifiedWeeklyDecision & interventionOutcomes on POST /weekly-review and renders them in prompt', async () => {
    const messages = buildWeeklyReviewPrompt({
      sessions: [],
      bodyweightEntries: [],
      unifiedWeeklyDecision: {
        primaryCause: 'fueling_deficit',
        headline: '恢复受营养缺口拖累，先稳热量再加负荷',
        rationale: '近 7 天热量达标率 72%，股四头恢复 52%',
        nutritionAdherencePct: 72,
        avgMuscleReadinessPct: 52,
      },
      interventionOutcomes: [
        {
          appliedAt: '2026-12-25',
          triggerType: 'intra_week',
          summary: 'Squat -5%',
          verdict: 'improved',
        },
      ],
    });

    const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMsg).toContain('[跨模块联合周决策（训练 × 恢复 × 营养）]');
    expect(userMsg).toContain('主因判定: fueling_deficit');
    expect(userMsg).toContain('营养达标率: 72%');
    expect(userMsg).toContain('[近期调参干预效果追踪]');
    expect(userMsg).toContain('Squat -5% | 效果=improved');

    global.fetch = mockGeminiJsonResponse({
      schemaVersion: 2,
      weekSummary: 'ok',
      liftAnalysis: [],
      volumeTrend: 'stable',
      volumeAndMuscleCheck: 'ok',
      bodyCompAndNutrition: 'ok',
      fatigueSigns: [],
      deloadRecommendation: { needed: false, level: 'none', reasoning: 'ok' },
      suggestions: [],
      nextWeekFocus: 'Eat to target',
    }) as unknown as typeof fetch;

    const resp = await aiRoutes.fetch(
      new Request('http://localhost/weekly-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessions: [],
          bodyweightEntries: [],
          unifiedWeeklyDecision: {
            primaryCause: 'fueling_deficit',
            headline: 'Fueling deficit limiting recovery',
            rationale: '72% calorie adherence',
            nutritionAdherencePct: 72,
            avgMuscleReadinessPct: 52,
          },
          interventionOutcomes: [
            {
              appliedAt: '2026-12-25',
              triggerType: 'intra_week',
              summary: 'Squat -5%',
              verdict: 'improved',
            },
          ],
        }),
      }),
      testEnv,
    );

    expect(resp.status).toBe(200);
  });

  it('renders VBT trackingMode, avgConfidence, and warnings concisely in daily strength analysis', async () => {
    const messages = buildDailyStrengthAnalysisPrompt({
      session: { durationSeconds: 3600, totalVolume: 4200, completionRate: 1 },
      exercises: [],
      formAnalyses: [
        {
          exerciseNameEn: 'Squat',
          exerciseNameZh: '深蹲',
          liftFamily: 'squat',
          setNumber: 1,
          weightKg: 140,
          repCount: 5,
          velocityLossPct: 18,
          trackingMode: 'barbell_yolo',
          avgConfidence: 0.87,
          warnings: ['Slight camera tilt'],
        },
      ],
    });

    const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMsg).toContain('模式 barbell_yolo');
    expect(userMsg).toContain('置信度 87%');
    expect(userMsg).toContain('提示 Slight camera tilt');

    global.fetch = mockGeminiJsonResponse({
      summary: 'ok',
      highlights: [],
      suggestions: [],
    }) as unknown as typeof fetch;

    const resp = await aiRoutes.fetch(
      new Request('http://localhost/daily-strength-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session: { durationSeconds: 3600, totalVolume: 4200, completionRate: 1 },
          exercises: [],
          formAnalyses: [
            {
              exerciseNameEn: 'Squat',
              exerciseNameZh: '深蹲',
              liftFamily: 'squat',
              setNumber: 1,
              weightKg: 140,
              repCount: 5,
              trackingMode: 'barbell_yolo',
              avgConfidence: 0.87,
              warnings: ['Slight camera tilt'],
            },
          ],
        }),
      }),
      testEnv,
    );

    expect(resp.status).toBe(200);
  });

  it('injects blacklist & weeklyVolumeBounds into generate-plan prompt and attaches deterministic policyWarnings', async () => {
    const messages = buildPlanGenerationPrompt({
      goalType: 'strength',
      trainingDaysPerWeek: 3,
      maxSessionDuration: 60,
      durationWeeks: 4,
      includesDeload: false,
      blacklistExercises: ['Behind Neck Press'],
      weeklyVolumeBounds: { min: 10, max: 16 },
    });

    const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMsg).toContain('Blacklisted exercises');
    expect(userMsg).toContain('Behind Neck Press');
    expect(userMsg).toContain('10–16 working sets per week');

    global.fetch = mockGeminiJsonResponse({
      name: 'Preflight Test Plan',
      type: 'strength',
      description: 'Test',
      weeks: [
        {
          weekNumber: 1,
          phase: 'accumulation',
          focus: 'Base',
          days: [
            {
              dayNumber: 1,
              title: 'Day 1',
              mainFocus: 'upper',
              estimatedDuration: 60,
              exercises: [
                {
                  exerciseNameEn: 'Behind Neck Press',
                  role: 'accessory',
                  targetSets: 12,
                  targetReps: 8,
                  targetRepRange: '8-10',
                  targetRpe: 8,
                  targetPercent: null,
                  notes: '',
                },
                {
                  exerciseNameEn: 'Bench Press',
                  role: 'competition',
                  targetSets: 8,
                  targetReps: 5,
                  targetRepRange: null,
                  targetRpe: 8,
                  targetPercent: null,
                  notes: '',
                },
              ],
            },
          ],
        },
      ],
    }) as unknown as typeof fetch;

    const resp = await aiRoutes.fetch(
      new Request('http://localhost/generate-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goalType: 'strength',
          trainingDaysPerWeek: 3,
          maxSessionDuration: 60,
          durationWeeks: 4,
          includesDeload: false,
          unknownMaxes: true,
          blacklistExercises: ['Behind Neck Press'],
          weeklyVolumeBounds: { min: 10, max: 16 },
        }),
      }),
      testEnv,
    );

    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      success: boolean;
      data: { name: string; policyWarnings: string[] };
    };
    expect(body.success).toBe(true);
    expect(body.data.name).toBe('Preflight Test Plan');
    expect(body.data.policyWarnings).toHaveLength(2);
    expect(body.data.policyWarnings[0]).toContain('Behind Neck Press');
    expect(body.data.policyWarnings[1]).toContain('20');
  });
});
