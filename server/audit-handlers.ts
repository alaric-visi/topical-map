/**
 * POST /api/topical-map/sitemap: reads a site's sitemap so its pages can be
 * matched to the map (coverage audit) or compared with it (competitors).
 * Only parsed page URLs are returned, never page content.
 */
import { SiteError, readSitemaps } from './site-fetch';
import { sha256Hex, signSession, Session } from './guard';
import { sitemapInput } from './schemas';
import { ServerContext, guard, json, log, needsSecretOnly, safeGet, safeSet, settings, spend } from './handlers';

const SESSION_TTL_MS = 20 * 60 * 1000;
const SITEMAP_TTL_S = 6 * 60 * 60;
export const MAX_SITE_URLS = 5000;
const MAX_SITEMAP_FILES = 25;

async function refreshSession(secret: string, visitor: string, existing: Session | null, now: number) {
  const session: Session = existing ? { ...existing, exp: now + SESSION_TTL_MS } : { sid: crypto.randomUUID(), visitor, exp: now + SESSION_TTL_MS, fills: 0 };
  return { token: await signSession(secret, session), exp: session.exp };
}

const STATUS: Record<SiteError['code'], number> = { bad_site: 400, blocked_site: 400, unreachable: 502, too_large: 413, no_sitemap: 404 };

export async function handleSitemap(request: Request, ctx: ServerContext): Promise<Response> {
  const g = await guard(request, ctx, v => sitemapInput.safeParse(v), true, needsSecretOnly);
  if (!g.ok) return g.response;
  const s = settings(ctx.env);
  const { input, kv, visitor, secret } = g;
  const now = ctx.now?.() ?? Date.now();
  const started = Date.now();
  const site = input.site.trim().toLowerCase().replace(/\/+$/, '');
  const cacheKey = `tm:sitemap:${await sha256Hex(site)}`;

  const cached = await safeGet(kv, cacheKey);
  if (cached) {
    return json(200, { ...JSON.parse(cached), cached: true, session: await refreshSession(secret, visitor, g.session, now) });
  }
  const refused = await spend(kv, 'sitemaps', visitor, s.sitemapsPerVisitor, s.sitemapsPerDay, now);
  if (refused) return refused;

  try {
    const result = await readSitemaps(
      input.site,
      { fetchImpl: ctx.fetchImpl, resolve: ctx.resolve },
      { maxUrls: MAX_SITE_URLS, maxFiles: MAX_SITEMAP_FILES, deadline: started + Math.max(5000, s.timeLimitMs - 8000) }
    );
    const body = { ...result, fetchedAt: new Date(now).toISOString() };
    log(ctx, { kind: 'sitemap', host: new URL(result.origin).hostname, urls: result.urls.length, files: result.sitemaps.length, truncated: result.truncated, ms: Date.now() - started });
    if (!result.truncated || result.urls.length >= MAX_SITE_URLS) await safeSet(kv, cacheKey, JSON.stringify(body), SITEMAP_TTL_S);
    return json(200, { ...body, cached: false, session: await refreshSession(secret, visitor, g.session, now) });
  } catch (e) {
    if (e instanceof SiteError) {
      log(ctx, { kind: 'sitemap', error: e.code, ms: Date.now() - started });
      return json(STATUS[e.code], { code: e.code, message: e.message });
    }
    log(ctx, { kind: 'sitemap', error: 'unexpected', message: e instanceof Error ? e.message : String(e) });
    return json(500, { code: 'unreachable', message: 'The sitemap couldn’t be read.' });
  }
}
