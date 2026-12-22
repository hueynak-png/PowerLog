/** @jest-environment node */

import { describe, expect, it } from '@jest/globals';

import app, { type Env } from '../../backend/src/index';
import type { PlannedSet } from '../../src/domain/types';
import { calculateE1rmBrzycki } from '../../src/lib/e1rm';
import { parseCanonicalChatGPTPlanText } from '../../src/services/parseCanonicalChatGPTPlanText';
import {
  buildAdjustmentSummary,
  sanitizeAndApplyAdjustments,
} from '../../src/services/programInstantiation/fatigueAdjustment';
import type {
  AiAdjustmentPatch,
  SanitizedAdjustment,
} from '../../src/services/programInstantiation/fatigueAdjustment';

const TEST_TOKEN = 'secret-token';

const envWithToken = (authToken: string | undefined, extra?: Partial<Env>): Env =>
  ({ AUTH_TOKEN: authToken, ENVIRONMENT: 'test', ...extra } as unknown as Env);

const requestAi = async (
  authorization?: string,
  authToken?: string,
  body = '{bad-json',
  extraEnv?: Partial<Env>,
): Promise<Response> =>
  app.request(
    '/ai/session-summary',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authorization === undefined ? {} : { Authorization: authorization }),
      },
      body,
    },
    envWithToken(authToken, extraEnv),
  );

describe('authMiddleware, aiHandler, and production CORS hardening', () => {
  it('returns 503 when AUTH_TOKEN is empty even for an empty bearer token request', async () => {
    const response = await requestAi('Bearer ', '');

    expect(response.status).toBe(503);
  });

  it('returns 503 when AUTH_TOKEN is undefined', async () => {
    const response = await requestAi('Bearer ', undefined);

    expect(response.status).toBe(503);
  });

  it('returns 401 when Authorization is missing', async () => {
    const response = await requestAi(undefined, TEST_TOKEN);

    expect(response.status).toBe(401);
  });

  it('returns 401 when the bearer token is wrong', async () => {
    const response = await requestAi('Bearer wrong-token', TEST_TOKEN);

    expect(response.status).toBe(401);
  });

  it('passes auth on valid token and returns 400 on malformed JSON body instead of 500', async () => {
    const response = await requestAi(`Bearer ${TEST_TOKEN}`, TEST_TOKEN, '{not-json');

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Invalid JSON body' });
  });

  it('restricts CORS origin reflection in production to ALLOWED_ORIGIN allowlist', async () => {
    const prodEnv = envWithToken(TEST_TOKEN, {
      ENVIRONMENT: 'production',
      ALLOWED_ORIGIN: 'https://ironbase.app',
    });

    const allowed = await app.request(
      '/',
      { headers: { Origin: 'https://ironbase.app' } },
      prodEnv,
    );
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://ironbase.app');

    const blocked = await app.request(
      '/',
      { headers: { Origin: 'https://evil.example' } },
      prodEnv,
    );
    expect(blocked.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('calculateE1rmBrzycki hardening', () => {
  it('returns a finite positive value for high rep counts', () => {
    for (const reps of [37, 45]) {
      const value = calculateE1rmBrzycki(100, reps);

      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThan(0);
    }
  });

  it('returns 0 for NaN or Infinity inputs', () => {
    expect(calculateE1rmBrzycki(NaN, 5)).toBe(0);
    expect(calculateE1rmBrzycki(100, NaN)).toBe(0);
    expect(calculateE1rmBrzycki(Infinity, 5)).toBe(0);
    expect(calculateE1rmBrzycki(100, Infinity)).toBe(0);
  });
});

describe('fatigue adjustment hardening', () => {
  const plannedSet = {
    id: 'set-1',
    targetLoad: 100,
    baseTargetLoad: 100,
  } as unknown as PlannedSet;

  it('skips patches with action no_change', () => {
    const patch: AiAdjustmentPatch = {
      plannedSetId: plannedSet.id,
      action: 'no_change',
      reason: 'No change needed',
    };

    expect(sanitizeAndApplyAdjustments([plannedSet], [patch])).toEqual([]);
  });

  it('formats a 1.0 multiplier as 0.0% without a bogus plus sign', () => {
    const adjustment: SanitizedAdjustment = {
      set: plannedSet,
      loadMultiplier: 1.0,
      newTargetLoad: 100,
      rpeDelta: 0,
      reason: 'No material change',
    };

    const summary = buildAdjustmentSummary([adjustment]);

    expect(summary).toContain('0.0%');
    expect(summary).not.toContain('+0.0%');
  });
});

describe('parseCanonicalChatGPTPlanText hardening', () => {
  it('throws when the same week contains duplicate Day 1 sections', () => {
    const planText = [
      'Plan: Duplicate Day Regression',
      'DurationWeeks: 1',
      'Week 1',
      'WeekPhase: accumulation',
      'Day 1 | Upper',
      'Exercise: Back Squat',
      'Set: warmup | sets=1 | reps=5 | rpe=8',
      'Day 1 | Lower',
    ].join('\n');

    expect(() => parseCanonicalChatGPTPlanText(planText)).toThrow(/Day 1 重复/);
  });
});
