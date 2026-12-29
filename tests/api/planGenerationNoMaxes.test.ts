import { afterEach, describe, expect, it, jest } from '@jest/globals';

import type { Env } from '../../backend/src/index';
import { buildPlanGenerationPrompt } from '../../backend/src/prompts/planGeneration';
import { aiRoutes } from '../../backend/src/routes/ai';

const originalFetch = global.fetch;

type PromptMessage = ReturnType<typeof buildPlanGenerationPrompt>[number];

const getMessage = (messages: PromptMessage[], role: 'system' | 'user') => {
  const message = messages.find((entry) => entry.role === role);
  if (!message) {
    throw new Error(`Expected a ${role} prompt message`);
  }
  return message;
};

type GeneratePlanResponse = {
  success: boolean;
  data: {
    weeks: Array<{
      days: Array<{
        title?: string;
        exercises: Array<{
          targetRepRange?: string | null;
          targetPercent?: number | null;
          targetLoad?: number | null;
        }>;
      }>;
    }>;
  };
};

type GeneratePlanErrorResponse = {
  error: string;
  message?: string;
};

const createGeminiFetchMock = (body: unknown) =>
  jest.fn(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type' ? 'application/json' : null,
    },
    json: async () => body,
    text: async () => JSON.stringify(body),
  }));

const createPlanRequest = (overrides: Record<string, unknown> = {}) =>
  new Request('http://localhost/generate-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      goalType: 'hypertrophy',
      trainingDaysPerWeek: 3,
      maxSessionDuration: 60,
      durationWeeks: 4,
      includesDeload: false,
      unknownMaxes: true,
      skipBigThree: true,
      ...overrides,
    }),
  });

const testEnv = {
  GEMINI_API_KEY: 'test-gemini-key',
} as unknown as Env;

describe('plan generation without maxes / SBD optional', () => {
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('builds a no-1RM auto-calibration prompt with double progression and skip-Big-3 guidance', () => {
    const messages = buildPlanGenerationPrompt({
      goalType: 'hypertrophy',
      trainingDaysPerWeek: 3,
      maxSessionDuration: 60,
      durationWeeks: 4,
      includesDeload: false,
      unknownMaxes: true,
      skipBigThree: true,
    });

    const system = getMessage(messages, 'system');
    const user = getMessage(messages, 'user');

    expect(user.content).toContain('Unknown');
    expect(user.content).toContain('auto-calibration');
    expect(user.content).not.toContain('Squat: null');
    expect(user.content).not.toContain('undefined');
    expect(user.content).toContain('double_progression');
    expect(user.content).toContain('Skip barbell squat, barbell bench press, and barbell deadlift');
    expect(system.content).toContain('"targetRepRange"');
  });

  it('preserves numeric squat, bench, and deadlift maxes in the user prompt', () => {
    const messages = buildPlanGenerationPrompt({
      goalType: 'hypertrophy',
      trainingDaysPerWeek: 3,
      maxSessionDuration: 60,
      durationWeeks: 4,
      includesDeload: false,
      squatMax: 160,
      benchMax: 110,
      deadliftMax: 200,
    });

    const user = getMessage(messages, 'user');

    expect(user.content).toContain('Squat: 160kg');
    expect(user.content).toContain('Bench: 110kg');
    expect(user.content).toContain('Deadlift: 200kg');
  });

  it('serves POST /generate-plan without maxes and preserves targetRepRange from Gemini output', async () => {
    const candidatePlan = {
      name: 'No-Maxes Hypertrophy Plan',
      type: 'hypertrophy',
      description: 'A 4-week hypertrophy plan built without Big-3 lifts.',
      weeks: [
        {
          weekNumber: 1,
          phase: 'entry',
          focus: 'Calibration week',
          days: [
            {
              dayNumber: 1,
              title: 'Upper Body',
              mainFocus: 'upper',
              estimatedDuration: 60,
              exercises: [
                {
                  exerciseNameEn: 'Lat Pulldown',
                  role: 'accessory',
                  targetSets: 3,
                  targetReps: 10,
                  targetRepRange: '8-12',
                  targetRpe: 7,
                  targetPercent: null,
                  notes: 'Calibration week; use a comfortable load.',
                },
                {
                  exerciseNameEn: 'Incline Dumbbell Press',
                  role: 'accessory',
                  targetSets: 3,
                  targetReps: 10,
                  targetRepRange: '8-12',
                  targetRpe: 7,
                  targetPercent: null,
                  notes: 'Calibration week; double progression will adjust load.',
                },
              ],
            },
          ],
        },
      ],
    };

    const geminiBody = {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [{ text: JSON.stringify(candidatePlan) }],
          },
          finishReason: 'STOP',
        },
      ],
    };

    const mockFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? 'application/json' : null,
      },
      json: async () => geminiBody,
      text: async () => JSON.stringify(geminiBody),
    }));

    global.fetch = mockFetch as unknown as typeof fetch;

    const request = new Request('http://localhost/generate-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goalType: 'hypertrophy',
        trainingDaysPerWeek: 3,
        maxSessionDuration: 60,
        durationWeeks: 4,
        includesDeload: false,
        unknownMaxes: true,
        skipBigThree: true,
      }),
    });

    const env = {
      GEMINI_API_KEY: 'test-gemini-key',
    } as unknown as Env;

    const response = await aiRoutes.fetch(request, env);
    expect(response.status).toBe(200);

    const body = (await response.json()) as GeneratePlanResponse;
    expect(body.success).toBe(true);
    expect(body.data.weeks[0].days[0].exercises[0].targetRepRange).toBe('8-12');
  });

  it('rejects MAX_TOKENS truncated Gemini output with HTTP 502 instead of salvaging partial JSON', async () => {
    const truncatedPlanText =
      '{"name":"Truncated Plan","type":"hypertrophy","description":"Partial plan","weeks":[{"weekNumber":1,"phase":"entry","focus":"Calibration","days":[{"dayNumber":1,"title":"Upper Body","mainFocus":"upper","estimatedDuration":60,"exercises":[{"exerciseNameEn":"Lat Pulldown","role":"accessory","targetSets":3,"targetReps":10,"targetRepRange":"8-12"';

    const geminiBody = {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [{ text: truncatedPlanText }],
          },
          finishReason: 'MAX_TOKENS',
        },
      ],
    };

    global.fetch = createGeminiFetchMock(geminiBody) as unknown as typeof fetch;

    const response = await aiRoutes.fetch(createPlanRequest(), testEnv);
    expect(response.status).toBe(502);

    const body = (await response.json()) as GeneratePlanErrorResponse;
    expect(body.error).toBe('AI response incomplete');
    expect(body.message).toContain('内容过长被截断');
    expect(body.message).toContain('减少训练周数');
  });

  it('rejects a malformed plan where a training day is missing exercises with HTTP 502 and a clear Chinese error', async () => {
    const malformedPlan = {
      name: 'Malformed Hypertrophy Plan',
      type: 'hypertrophy',
      description: 'A plan with a day missing its exercises array.',
      weeks: [
        {
          weekNumber: 1,
          phase: 'entry',
          focus: 'Calibration week',
          days: [
            {
              dayNumber: 1,
              title: 'Upper Body',
              mainFocus: 'upper',
              estimatedDuration: 60,
            },
          ],
        },
      ],
    };

    const geminiBody = {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [{ text: JSON.stringify(malformedPlan) }],
          },
          finishReason: 'STOP',
        },
      ],
    };

    global.fetch = createGeminiFetchMock(geminiBody) as unknown as typeof fetch;

    const response = await aiRoutes.fetch(createPlanRequest(), testEnv);
    expect(response.status).toBe(502);

    const body = (await response.json()) as GeneratePlanErrorResponse;
    expect(body.error).toBe('AI response incomplete');
    expect(body.message).toContain('第 1 周');
    expect(body.message).toContain('缺少动作列表');
  });

  it('strips hallucinated targetPercent and targetLoad when maxes are unknown and ignores accidental rest-day objects', async () => {
    const candidatePlan = {
      name: 'No-Maxes Hygiene Plan',
      type: 'hypertrophy',
      description: 'Plan with hallucinated percentages and an accidental rest day.',
      weeks: [
        {
          weekNumber: 1,
          phase: 'entry',
          focus: 'Calibration week',
          days: [
            {
              dayNumber: 1,
              title: 'Upper Body',
              mainFocus: 'upper',
              estimatedDuration: 60,
              exercises: [
                {
                  exerciseNameEn: 'Lat Pulldown',
                  role: 'accessory',
                  targetSets: 3,
                  targetReps: 10,
                  targetRepRange: '8-12',
                  targetRpe: 7,
                  targetPercent: 75,
                  targetLoad: 80,
                  notes: 'Calibration week; use a comfortable load.',
                },
                {
                  exerciseNameEn: 'Incline Dumbbell Press',
                  role: 'accessory',
                  targetSets: 3,
                  targetReps: 10,
                  targetRepRange: '8-12',
                  targetRpe: 7,
                  targetPercent: 70,
                  targetLoad: 60,
                  notes: 'Calibration week; double progression will adjust load.',
                },
              ],
            },
            {
              dayNumber: 2,
              title: 'Rest Day',
              mainFocus: 'recovery',
              estimatedDuration: 0,
            },
          ],
        },
      ],
    };

    const geminiBody = {
      candidates: [
        {
          content: {
            role: 'model',
            parts: [{ text: JSON.stringify(candidatePlan) }],
          },
          finishReason: 'STOP',
        },
      ],
    };

    global.fetch = createGeminiFetchMock(geminiBody) as unknown as typeof fetch;

    const response = await aiRoutes.fetch(createPlanRequest(), testEnv);
    expect(response.status).toBe(200);

    const body = (await response.json()) as GeneratePlanResponse;
    expect(body.success).toBe(true);
    expect(body.data.weeks[0].days).toHaveLength(1);
    expect(body.data.weeks[0].days[0].title).toBe('Upper Body');

    const exercises = body.data.weeks[0].days[0].exercises;
    expect(exercises).toHaveLength(2);
    for (const exercise of exercises) {
      expect(exercise.targetPercent).toBeNull();
      expect(exercise.targetLoad).toBeNull();
    }
  });

  it('coerces percentage progression to double_progression without maxes and includes default Chinese output, catalog, and SSOT precedence rules', () => {
    const messages = buildPlanGenerationPrompt({
      goalType: 'hypertrophy',
      trainingDaysPerWeek: 3,
      maxSessionDuration: 60,
      durationWeeks: 4,
      includesDeload: false,
      unknownMaxes: true,
      progressionStyle: 'percentage',
    });

    const system = getMessage(messages, 'system');
    const user = getMessage(messages, 'user');

    expect(user.content).toContain('Progression style: double_progression');
    expect(user.content).not.toContain('Progression style: percentage');
    expect(system.content).toContain('输出语言（简体中文）');
    expect(system.content).toContain('Canonical Exercise Catalog');
    expect(system.content).toContain('SSOT 与安全红线');
    expect(system.content).toContain('最高优先级');
  });
});
