// Flat adapter for the external dynamic path POST /api/sync/chatgpt/plans/:syncId/ack.
//
// vercel.json rewrites that external path to /api/sync-chatgpt-plan-ack?syncId=:syncId so
// the request is routed to this exact-path Function before the SPA fallback can swallow it.
// This adapter only reconstructs the original external URL and delegates to the existing
// acknowledge handler. No business logic, auth, or response formatting is duplicated here.
import { createChatGPTPlanHandlers } from '../server/chatgptPlanSync/handlers';

const handlers = createChatGPTPlanHandlers();

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const syncId = url.searchParams.get('syncId') ?? '';
    const originalUrl = new URL(
      `/api/sync/chatgpt/plans/${encodeURIComponent(syncId)}/ack`,
      url.origin,
    ).toString();
    return handlers.acknowledge(new Request(originalUrl, request));
  },
};
