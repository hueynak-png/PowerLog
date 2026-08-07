// Flat gateway Function for the two dynamic external API paths:
//   POST /api/sync/chatgpt/plans/:syncId/ack
//   POST /api/ai/:endpoint
//
// vercel.json rewrites those external paths to /api/vercel-dynamic-gateway?target=...&...=...
// so the requests reach this exact-path Function BEFORE the SPA fallback can swallow them
// (the builder emits the original dynamic Function routes after the SPA fallback, which is
// why they were unreachable). This gateway only reconstructs the original external URL and
// delegates to the existing handlers. No business logic, auth, or response formatting is
// duplicated here.
import { createChatGPTPlanHandlers } from '../server/chatgptPlanSync/handlers';
import { handleProxyAiRequest } from './ai/[endpoint]';
import { jsonResponse } from '../server/webAuth';

const chatgptPlanHandlers = createChatGPTPlanHandlers();

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const target = url.searchParams.get('target');

    if (target === 'ack') {
      const syncId = url.searchParams.get('syncId') ?? '';
      const originalUrl = new URL(
        `/api/sync/chatgpt/plans/${encodeURIComponent(syncId)}/ack`,
        url.origin,
      ).toString();
      return chatgptPlanHandlers.acknowledge(new Request(originalUrl, request));
    }

    if (target === 'ai') {
      const endpoint = url.searchParams.get('endpoint') ?? '';
      const originalUrl = new URL(`/api/ai/${encodeURIComponent(endpoint)}`, url.origin).toString();
      return handleProxyAiRequest(new Request(originalUrl, request));
    }

    return jsonResponse({ error: 'Not found' }, 404);
  },
};
