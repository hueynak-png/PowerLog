// Flat adapter for the external dynamic path POST /api/ai/:endpoint.
//
// vercel.json rewrites that external path to /api/ai-proxy?endpoint=:endpoint so the
// request is routed to this exact-path Function before the SPA fallback can swallow it.
// This adapter only reconstructs the original external URL and delegates to the existing
// AI proxy handler. No business logic, auth, or response formatting is duplicated here.
import { handleProxyAiRequest } from './ai/[endpoint]';

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const endpoint = url.searchParams.get('endpoint') ?? '';
    const originalUrl = new URL(`/api/ai/${encodeURIComponent(endpoint)}`, url.origin).toString();
    return handleProxyAiRequest(new Request(originalUrl, request));
  },
};
