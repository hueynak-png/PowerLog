/** @jest-environment node */

import {
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import app, { type Env } from '../../backend/src/index';
import { getAiTierForEndpoint } from '../../backend/src/lib/aiQuota';
import { verifyCloudflareAccessRequest } from '../../backend/src/lib/cloudflareAccess';
import { buildFormAnalysisPrompt } from '../../backend/src/prompts/formAnalysis';
import { buildWeeklyReviewPrompt } from '../../backend/src/prompts/weeklyReview';
import type { FormAnalysisPromptInput } from '../../backend/src/prompts/formAnalysis';
import type { WeeklyReviewInput } from '../../backend/src/prompts/weeklyReview';
import type { ChatMessage } from '../../backend/src/services/gemini';

interface InlineImageShape {
  mimeType: string;
  data: string;
}

interface PromptMessageShape {
  role: string;
  content: string;
  inlineImages?: InlineImageShape[];
}

const findMessage = (
  messages: ChatMessage[],
  role: 'system' | 'user',
): PromptMessageShape => {
  const message = messages.find((candidate) => candidate.role === role);
  if (!message) {
    throw new Error(`Missing ${role} message`);
  }

  return message as unknown as PromptMessageShape;
};

const baseExercise: FormAnalysisPromptInput['exercise'] = {
  nameZh: '深蹲',
  nameEn: 'Back Squat',
  liftFamily: 'squat',
  weightKg: 100,
  plannedReps: 5,
  plannedRpe: 8,
};

const baseReport: FormAnalysisPromptInput['report'] = {
  activeSide: 'right',
  durationMs: 45000,
  fps: 30,
  repCount: 5,
  velocityLossPct: 18.4,
  suggestedRpe: 8.5,
  firstRepMcvMs: 0.62,
  lastRepMcvMs: 0.51,
  depthPassRate: 0.8,
  avgTorsoLeanDeg: 22.3,
  maxBarDriftNorm: 0.12,
  flagSummary: { butt_wink: 2 },
  avgConfidence: 0.91,
  calibrated: true,
  reps: [{ repIndex: 1, mcvMs: 0.62 }],
  warnings: [],
};

const baseWeeklyReviewInput: WeeklyReviewInput = {
  sessions: [
    {
      date: '2024-03-04',
      durationSeconds: 3600,
      totalVolume: 8200,
      completionRate: 0.95,
      mainLifts: [
        {
          nameEn: 'Back Squat',
          nameZh: '深蹲',
          topWeight: 120,
          topReps: 5,
          avgRpe: 8,
        },
      ],
    },
  ],
  bodyweightEntries: [{ date: '2024-03-04', bodyweight: 82.4 }],
};

const formAnalysisSummary: NonNullable<
  WeeklyReviewInput['formAnalysisSummary']
> = [
  {
    liftFamily: 'squat',
    exerciseNameEn: 'Back Squat',
    exerciseNameZh: '深蹲',
    analyzedSets: 4,
    totalReps: 20,
    avgWeightKg: 110.5,
    avgVelocityLossPct: 12.5,
    avgLastRepMcvMs: 0.52,
    firstHalfAvgVlPct: 10.5,
    secondHalfAvgVlPct: 15.5,
    depthPassRate: 0.85,
    avgTorsoLeanDeg: 21.4,
    avgRpeDelta: 0.42,
    topFlags: [
      { flag: 'butt_wink', count: 3 },
      { flag: 'knee_cave', count: 2 },
    ],
  },
];

describe('getAiTierForEndpoint', () => {
  it("returns 'flash' for the form-analysis endpoint", () => {
    expect(getAiTierForEndpoint('form-analysis')).toBe('flash');
  });
});

describe('buildFormAnalysisPrompt', () => {
  it('strips the data URL prefix from keyframes into inlineImages', () => {
    const messages = buildFormAnalysisPrompt({
      exercise: baseExercise,
      report: baseReport,
      keyframes: [
        {
          tag: 'bottom',
          timestampMs: 1200,
          mimeType: 'image/jpeg',
          imageBase64: 'data:image/jpeg;base64,AAAABBBB',
        },
        {
          tag: 'lockout',
          timestampMs: 5000,
          mimeType: 'image/png',
          imageBase64: 'CCCCDDDD',
        },
      ],
    });

    const userMessage = findMessage(messages, 'user');

    expect(userMessage.inlineImages).toEqual([
      { mimeType: 'image/jpeg', data: 'AAAABBBB' },
      { mimeType: 'image/png', data: 'CCCCDDDD' },
    ]);
    expect(userMessage.inlineImages?.[0]?.data).not.toContain('data:image/jpeg');
    expect(userMessage.content).toContain('随附关键帧（按顺序）');
    expect(userMessage.content).toContain('底部 bottom');
    expect(userMessage.content).toContain('锁定 lockout');
  });

  it('omits inlineImages when keyframes are omitted', () => {
    const messages = buildFormAnalysisPrompt({
      exercise: baseExercise,
      report: baseReport,
    });

    const userMessage = findMessage(messages, 'user');

    expect(userMessage.inlineImages).toBeUndefined();
    expect(userMessage.content).toContain(
      '本次未提供关键帧图像，请仅基于定量指标给出评估',
    );
    expect(userMessage.content).not.toContain('随附关键帧');
  });

  it('filters out keyframes whose base64 payload is empty', () => {
    const messages = buildFormAnalysisPrompt({
      exercise: baseExercise,
      report: baseReport,
      keyframes: [
        {
          tag: 'setup',
          timestampMs: 150,
          mimeType: 'image/jpeg',
          imageBase64: 'data:image/jpeg;base64,',
        },
      ],
    });

    const userMessage = findMessage(messages, 'user');

    expect(userMessage.inlineImages).toBeUndefined();
    expect(userMessage.content).toContain(
      '本次未提供关键帧图像，请仅基于定量指标给出评估',
    );
  });

  it('wraps the report in <form_metrics> and notes in <user_notes>', () => {
    const messages = buildFormAnalysisPrompt({
      exercise: baseExercise,
      report: baseReport,
      userNotes: '  注意膝盖内扣  ',
    });

    const userMessage = findMessage(messages, 'user');

    expect(userMessage.content).toContain(
      `<form_metrics>${JSON.stringify(baseReport)}</form_metrics>`,
    );
    expect(userMessage.content).toContain('<user_notes>注意膝盖内扣</user_notes>');
    expect(userMessage.content).not.toContain('<user_notes>  注意膝盖内扣');
    expect(userMessage.content).toContain('重量：100kg');
    expect(userMessage.content).toContain('动作：深蹲 / Back Squat（类别：squat）');
  });

  it('omits the <user_notes> block when notes are blank', () => {
    const messages = buildFormAnalysisPrompt({
      exercise: baseExercise,
      report: baseReport,
      userNotes: '   ',
    });

    const userMessage = findMessage(messages, 'user');

    expect(userMessage.content).not.toContain('<user_notes>');
  });

  it("switches the prompt language instruction for 'en' vs 'zh'", () => {
    const enMessages = buildFormAnalysisPrompt({
      exercise: baseExercise,
      report: baseReport,
      locale: 'en',
    });
    const zhMessages = buildFormAnalysisPrompt({
      exercise: baseExercise,
      report: baseReport,
      locale: 'zh',
    });
    const defaultMessages = buildFormAnalysisPrompt({
      exercise: baseExercise,
      report: baseReport,
    });

    const enUser = findMessage(enMessages, 'user');
    const zhUser = findMessage(zhMessages, 'user');
    const defaultUser = findMessage(defaultMessages, 'user');

    expect(enUser.content).toContain('语言偏好：English');
    expect(enUser.content).not.toContain('语言偏好：简体中文');

    expect(zhUser.content).toContain('语言偏好：简体中文');
    expect(zhUser.content).not.toContain('语言偏好：English');

    expect(enUser.content).not.toBe(zhUser.content);
    expect(defaultUser.content).toBe(zhUser.content);
  });
});

describe('buildWeeklyReviewPrompt', () => {
  it('includes form and VBT trend metrics when formAnalysisSummary is provided', () => {
    const messages = buildWeeklyReviewPrompt({
      ...baseWeeklyReviewInput,
      formAnalysisSummary,
    });

    const userMessage = findMessage(messages, 'user');

    expect(userMessage.content).toContain('动作分析与速度趋势（VBT）');
    expect(userMessage.content).toContain('[squat] 深蹲 / Back Squat');
    expect(userMessage.content).toContain('平均速度损失 12.5%');
    expect(userMessage.content).toContain('前半段VL 10.5% → 后半段VL 15.5%');
    expect(userMessage.content).toContain('深度达标率 85%');
    expect(userMessage.content).toContain('主观-客观RPE偏差 +0.42');
    expect(userMessage.content).toContain('主要动作问题标记：butt_wink×3、knee_cave×2');
  });

  it('still works identically when formAnalysisSummary is omitted', () => {
    const withoutSummary = buildWeeklyReviewPrompt(baseWeeklyReviewInput);
    const withExplicitUndefined = buildWeeklyReviewPrompt({
      ...baseWeeklyReviewInput,
      formAnalysisSummary: undefined,
    });
    const withEmptySummary = buildWeeklyReviewPrompt({
      ...baseWeeklyReviewInput,
      formAnalysisSummary: [],
    });

    expect(withoutSummary).toEqual(withExplicitUndefined);
    expect(withoutSummary).toEqual(withEmptySummary);

    const userMessage = findMessage(withoutSummary, 'user');

    expect(userMessage.content).not.toContain('动作分析与速度趋势（VBT）');
    expect(userMessage.content).not.toContain('主要动作问题标记');
    expect(userMessage.content).not.toContain('平均速度损失');
    expect(userMessage.content).toContain('本周训练记录：');
    expect(userMessage.content).toContain('时长 60 分钟');
    expect(userMessage.content).toContain('深蹲（Back Squat）：120kg×5 | RPE 8');
    expect(userMessage.content).toContain('体重记录：');
    expect(userMessage.content).toContain('2024-03-04：82.4kg');
    expect(userMessage.content).toContain('本周营养记录：');
    expect(userMessage.content).toContain('本周无营养记录');
  });

  it('keeps all non-form-analysis content unchanged when the summary is added', () => {
    const withoutSummary = buildWeeklyReviewPrompt(baseWeeklyReviewInput);
    const withSummary = buildWeeklyReviewPrompt({
      ...baseWeeklyReviewInput,
      formAnalysisSummary,
    });

    const baseUser = findMessage(withoutSummary, 'user');
    const summaryUser = findMessage(withSummary, 'user');

    expect(summaryUser.content.startsWith(baseUser.content)).toBe(true);
    expect(summaryUser.content.length).toBeGreaterThan(baseUser.content.length);
  });
});

describe('local development auth fail-closed invariants', () => {
  const baseEnv = {
    ENVIRONMENT: 'development',
    LOCAL_DEV_EMAIL: 'hueynak@gmail.com',
    CF_ACCESS_TEAM_DOMAIN: 'https://polished-shape-8458.cloudflareaccess.com',
    CF_ACCESS_AUD: 'test-aud',
    CF_ACCESS_ALLOWED_EMAIL: 'hueynak@gmail.com',
  };

  it('authenticates on http://localhost when ENVIRONMENT=development and email is allowed', async () => {
    const req = new Request('http://localhost:8787/api/auth/session');
    const res = await verifyCloudflareAccessRequest(req, baseEnv);
    expect(res).toEqual({ authenticated: true, email: 'hueynak@gmail.com' });
  });

  it('rejects in production even on localhost with LOCAL_DEV_EMAIL set', async () => {
    const req = new Request('http://localhost:8787/api/auth/session');
    const res = await verifyCloudflareAccessRequest(req, { ...baseEnv, ENVIRONMENT: 'production' });
    expect(res).toEqual({ authenticated: false, reason: 'missing_token' });
  });

  it('rejects non-localhost hosts and requests with cf-ray header', async () => {
    const prodHostReq = new Request('https://ironbase.rackhex.com/api/auth/session');
    expect(await verifyCloudflareAccessRequest(prodHostReq, baseEnv)).toEqual({
      authenticated: false,
      reason: 'missing_token',
    });

    const cfProxiedReq = new Request('http://localhost:8787/api/auth/session', {
      headers: { 'cf-ray': 'abc123-SJC' },
    });
    expect(await verifyCloudflareAccessRequest(cfProxiedReq, baseEnv)).toEqual({
      authenticated: false,
      reason: 'missing_token',
    });
  });

  it('rejects LOCAL_DEV_EMAIL outside CF_ACCESS_ALLOWED_EMAIL', async () => {
    const req = new Request('http://localhost:8787/api/auth/session');
    const res = await verifyCloudflareAccessRequest(req, {
      ...baseEnv,
      LOCAL_DEV_EMAIL: 'stranger@example.com',
    });
    expect(res).toEqual({
      authenticated: false,
      reason: 'forbidden_email',
      email: 'stranger@example.com',
    });
  });
});

describe('POST /api/ai/form-analysis real FormRepMetric payload validation', () => {
  it('accepts full FormRepMetric rep objects including flags arrays', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      overallScore: 84,
                      verdict: 'Good squat depth and bar path.',
                      strengths: ['Controlled eccentric'],
                      issues: [],
                      rpeAssessment: { estimatedRpe: 8, rationale: 'Velocity loss ~12%' },
                      nextSetRecommendation: 'Keep load at 100kg.',
                    }),
                  },
                ],
              },
            },
          ],
          modelVersion: 'gemini-2.5-flash',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    try {
      const devEnv = {
        ENVIRONMENT: 'development',
        LOCAL_DEV_EMAIL: 'hueynak@gmail.com',
        CF_ACCESS_ALLOWED_EMAIL: 'hueynak@gmail.com',
        GEMINI_API_KEY: 'test-gemini-key',
      } as unknown as Env;

      const response = await app.request(
        'http://localhost:8787/api/ai/form-analysis',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            exercise: {
              nameEn: 'Back Squat',
              nameZh: '深蹲',
              liftFamily: 'squat',
              weightKg: 100,
              plannedReps: 5,
              plannedRpe: 8,
            },
            report: {
              activeSide: 'right',
              durationMs: 14200,
              fps: 30,
              repCount: 2,
              velocityLossPct: 12.1,
              suggestedRpe: 8,
              firstRepMcvMs: 0.61,
              lastRepMcvMs: 0.54,
              depthPassRate: 1,
              avgTorsoLeanDeg: 24.5,
              maxBarDriftNorm: 0.08,
              flagSummary: { forward_lean: 1 },
              avgConfidence: 0.93,
              calibrated: true,
              reps: [
                {
                  repNumber: 1,
                  startTimeMs: 1000,
                  bottomTimeMs: 2400,
                  endTimeMs: 3600,
                  eccentricMs: 1400,
                  concentricMs: 1200,
                  meanConcentricVelocityPxPerSec: 210,
                  meanConcentricVelocityMs: 0.61,
                  velocityLossPct: 0,
                  squatDepthRatio: 1.04,
                  minKneeAngleDeg: 78,
                  maxTorsoLeanDeg: 21.2,
                  barDriftNorm: 0.04,
                  stickingPointTimeMs: 2900,
                  stickingPointHeightPct: 42,
                  stickingPointVelocityDropPct: 18,
                  stickingPointX: 0.51,
                  stickingPointY: 0.62,
                  flags: [],
                },
                {
                  repNumber: 2,
                  startTimeMs: 4800,
                  bottomTimeMs: 6300,
                  endTimeMs: 7600,
                  eccentricMs: 1500,
                  concentricMs: 1300,
                  meanConcentricVelocityPxPerSec: 185,
                  meanConcentricVelocityMs: 0.54,
                  velocityLossPct: 12.1,
                  squatDepthRatio: 1.01,
                  minKneeAngleDeg: 81,
                  maxTorsoLeanDeg: 27.8,
                  barDriftNorm: 0.08,
                  flags: ['forward_lean'],
                },
              ],
              warnings: [],
            },
            locale: 'zh',
          }),
        },
        devEnv,
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as { success: boolean; data: { overallScore: number } };
      expect(body.success).toBe(true);
      expect(body.data.overallScore).toBe(84);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
