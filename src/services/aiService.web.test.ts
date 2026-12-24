jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getAIConfig,
  initAI,
  isAIConfigured,
  requestPlanParse,
  requestSessionSummary,
} from './aiService';

describe('Web AI service', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses the same-origin proxy without persisted configuration or an authorization header', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ success: true, data: { name: 'Two weeks', weeks: [] } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));

    await initAI();
    const result = await requestPlanParse({ planText: 'Week 1 Day 1: Squat 3x5' });

    expect(AsyncStorage.getItem).not.toHaveBeenCalled();
    expect(getAIConfig()).toEqual({ baseUrl: '/api/ai', authToken: '' });
    expect(isAIConfigured()).toBe(true);
    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/ai/parse-plan',
      expect.objectContaining({
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });

  it('rejects with the Chinese quota message from a 429 response without retrying', async () => {
    const message = '今日 AI 教练额度已用完，明天将自动重置。';
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ error: message, retryAfterSeconds: 3600 }),
      { status: 429, headers: { 'content-type': 'application/json' } },
    ));

    await initAI();

    await expect(requestSessionSummary({
      exercises: [],
      durationSeconds: 0,
      totalVolume: 0,
      completionRate: 0,
    })).rejects.toThrow(new Error(message));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects with a retry-after message for an English 429 response without retrying', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ error: 'Too many requests' }),
      {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'Retry-After': '45',
        },
      },
    ));

    await initAI();

    await expect(requestSessionSummary({
      exercises: [],
      durationSeconds: 0,
      totalVolume: 0,
      completionRate: 0,
    })).rejects.toThrow(new Error('AI 教练当前请求较多，请在 45 秒后重试。'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
