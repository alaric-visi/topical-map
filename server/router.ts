import { clientIp } from './guard';
import { handleExpand, handlePlan, handleStatus } from './handlers';
import { handleBrief, handleMetrics, handleSerp } from './data-handlers';
import { handleSitemap } from './audit-handlers';

export async function handleTopicalMapApi(
  req: Request,
  envRecord: Record<string, string | undefined> = process.env,
  fallbackIp?: string,
): Promise<Response> {
  const pathname = new URL(req.url).pathname.replace(/\/+$/, '');
  const ctx = {
    env: (key: string) => envRecord[key],
    ip: clientIp(req, fallbackIp ? () => fallbackIp : undefined),
  };

  if (pathname === '/api/topical-map/status') {
    if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });
    return handleStatus(req, ctx);
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  switch (pathname) {
    case '/api/topical-map/plan':
      return handlePlan(req, ctx);
    case '/api/topical-map/expand':
      return handleExpand(req, ctx);
    case '/api/topical-map/metrics':
      return handleMetrics(req, ctx);
    case '/api/topical-map/serp':
      return handleSerp(req, ctx);
    case '/api/topical-map/brief':
      return handleBrief(req, ctx);
    case '/api/topical-map/sitemap':
      return handleSitemap(req, ctx);
    default:
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
  }
}
