jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getAIConfig,
  initAI,
  isAIConfigured,
  requestNutritionParse,
  requestPlanGeneration,
  requestPlanParse,
  requestSessionSummary,
  requestWeeklyReview,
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

  it('retries a short request once when the first attempt rejects with a non-Error AbortError object', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = jest.spyOn(global, 'fetch')
        .mockRejectedValueOnce({ name: 'AbortError', message: 'The user aborted a request.' })
        .mockResolvedValueOnce(new Response(
          JSON.stringify({ success: true, data: { items: [], suggestedTags: ['high-protein'] } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ));

      await initAI();

      const pending = requestNutritionParse({ text: '2 eggs and a bowl of rice' });

      // Allow the first attempt to reject and register the retry delay timer.
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
      jest.advanceTimersByTime(1000);

      const result = await pending;

      expect(result.success).toBe(true);
      expect(result.data.suggestedTags).toEqual(['high-protein']);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not retry the long-running /generate-plan endpoint when the request times out with an AbortError', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue({
      name: 'AbortError',
      message: 'The user aborted a request.',
    });

    await initAI();

    await expect(requestPlanGeneration({
      goalType: 'hypertrophy',
      trainingDaysPerWeek: 4,
      maxSessionDuration: 60,
      durationWeeks: 8,
      includesDeload: true,
      squatMax: 140,
      benchMax: 100,
      deadliftMax: 180,
    })).rejects.toThrow('AI request timed out. Please try again.');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('streams SSE progress chunks and resolves final JSON result when onStreamProgress is provided', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      encoder.encode('event: status\ndata: {"phase":"streaming"}\n\n'),
      encoder.encode('event: chunk\ndata: {"delta":"{\\"weekSummary\\":","chars":15,"model":"gemini-helium"}\n\n'),
      encoder.encode(
        'event: result\ndata: {"success":true,"data":{"weekSummary":"Solid week","liftAnalysis":[],"volumeTrend":"stable","fatigueSigns":[],"suggestions":[],"deloadRecommendation":{"needed":false,"reasoning":"Fresh"},"nextWeekFocus":"Keep pushing"}}\n\n',
      ),
    ];

    let idx = 0;
    const mockBody = {
      getReader: () => ({
        read: async () => {
          if (idx < chunks.length) {
            return { done: false, value: chunks[idx++] };
          }
          return { done: true, value: undefined };
        },
      }),
    };

    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null),
      },
      body: mockBody,
    } as unknown as Response);

    const progressUpdates: Array<{ chars: number; model?: string }> = [];
    await initAI();

    const result = await requestWeeklyReview(
      { sessions: [], bodyweightEntries: [] },
      { onStreamProgress: (p) => progressUpdates.push({ chars: p.chars, model: p.model }) },
    );

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/ai/weekly-review?stream=1',
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      }),
    );
    expect(progressUpdates).toEqual([{ chars: 15, model: 'gemini-helium' }]);
    expect(result.data.weekSummary).toBe('Solid week');
  });
});
