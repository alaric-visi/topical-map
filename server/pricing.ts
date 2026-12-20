/**
 * DeepSeek API prices in US dollars per million tokens (deepseek-flash, from
 * September 10, 2026). Peak hours are 01:00–04:00 and 06:00–10:00 UTC, Monday
 * to Friday; every other hour is off-peak at half price. deepseek-v4-flash and
 * deepseek-v4-pro currently route to the same model at the same price.
 * Override with TOPICAL_MAP_PRICES if they change, as JSON:
 * {"deepseek-flash": {"peak": {"miss": 0.3, "hit": 0.006, "output": 1.2}, "offPeak": {"miss": 0.15, "hit": 0.003, "output": 0.6}}}
 */
interface Rate {
  miss: number;
  hit: number;
  output: number;
}
type Prices = Record<string, { peak: Rate; offPeak: Rate }>;

const FLASH = { peak: { miss: 0.3, hit: 0.006, output: 1.2 }, offPeak: { miss: 0.15, hit: 0.003, output: 0.6 } };
const DEFAULT_PRICES: Prices = {
  'deepseek-flash': FLASH,
  'deepseek-v4-flash': FLASH,
  'deepseek-v4-pro': FLASH,
};

/** DeepSeek's peak windows (UTC, weekdays). Chinese public holidays are off-peak but not modelled here. */
export function isPeak(at: number): boolean {
  const d = new Date(at);
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = d.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

export function costUsd(
  model: string,
  usage: { cacheHitTokens: number; cacheMissTokens: number; outputTokens: number },
  at: number,
  override?: string
): number | null {
  let prices = DEFAULT_PRICES;
  if (override) {
    try {
      prices = { ...prices, ...(JSON.parse(override) as Prices) };
    } catch {
      // ignore a malformed override
    }
  }
  const p = prices[model];
  if (!p) return null;
  const r = isPeak(at) ? p.peak : p.offPeak;
  const cost = (usage.cacheMissTokens * r.miss + usage.cacheHitTokens * r.hit + usage.outputTokens * r.output) / 1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}
