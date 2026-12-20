/**
 * Minimal streaming client for DeepSeek's Chat Completions API in JSON Output
 * mode. Uses fetch only, so it runs in Netlify Functions without an SDK.
 *
 * JSON Output guarantees valid JSON but not a particular shape, so callers
 * must say "JSON" in the prompt, show an example of the shape, and validate
 * what comes back.
 */

/** none turns thinking off; low, high and max turn it on at that effort. */
export type Effort = 'none' | 'low' | 'high' | 'max';

export interface LlmCall {
  apiKey: string;
  baseUrl?: string;
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  effort: Effort;
  /** An anonymous per-visitor ID; DeepSeek uses it for isolation and safety review. */
  userId?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  reasoningTokens: number;
}

/** Why the model stopped: finished, hit max_tokens, was filtered, or was cut short by DeepSeek. */
export type StopReason = 'complete' | 'length' | 'filtered' | 'interrupted';

export type LlmEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking' }
  | { type: 'usage'; usage: LlmUsage }
  | { type: 'stop'; reason: StopReason };

export type LlmErrorCode = 'overloaded' | 'misconfigured' | 'no_credit' | 'bad_request' | 'upstream';

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: LlmErrorCode
  ) {
    super(message);
  }
}

export const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

const STOP_REASONS: Record<string, StopReason> = {
  stop: 'complete',
  tool_calls: 'complete',
  length: 'length',
  content_filter: 'filtered',
  insufficient_system_resource: 'interrupted',
  aborted: 'interrupted',
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error('aborted'));
    });
  });

function errorFor(status: number, message: string): LlmError {
  if (status === 401 || status === 403) return new LlmError(`DeepSeek rejected the API key (${status}): ${message}`, status, 'misconfigured');
  if (status === 402) return new LlmError(`DeepSeek account is out of credit: ${message}`, status, 'no_credit');
  if (status === 400 || status === 404 || status === 422) return new LlmError(`DeepSeek rejected the request (${status}): ${message}`, status, 'bad_request');
  return new LlmError(message, status || 503, RETRYABLE.has(status) || !status ? 'overloaded' : 'upstream');
}

async function send(call: LlmCall): Promise<Response> {
  const doFetch = call.fetchImpl ?? fetch;
  const body = JSON.stringify({
    model: call.model,
    messages: [
      { role: 'system', content: call.system },
      { role: 'user', content: call.user },
    ],
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: call.maxTokens,
    response_format: { type: 'json_object' },
    ...(call.effort === 'none' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: call.effort }),
    ...(call.userId ? { user_id: call.userId } : {}),
  });
  let lastStatus = 0;
  let lastMessage = 'DeepSeek did not respond.';
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await doFetch(`${(call.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${call.apiKey}` },
        body,
        signal: call.signal,
      });
    } catch (e) {
      if (call.signal?.aborted) throw e;
      lastMessage = 'Could not reach DeepSeek.';
      if (attempt === 0) await sleep(1200, call.signal);
      continue;
    }
    if (res.ok && res.body) return res;
    lastStatus = res.status;
    try {
      const data = (await res.json()) as { error?: { message?: string } };
      lastMessage = data.error?.message ?? lastMessage;
    } catch {
      // keep the default message
    }
    if (!RETRYABLE.has(res.status) || attempt === 1) break;
    const retryAfter = Number(res.headers.get('retry-after'));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 4000) : 1200, call.signal);
  }
  throw errorFor(lastStatus, lastMessage);
}

/** Streams the JSON text the model writes, a signal while it thinks, usage and the stop reason. */
export async function* streamJson(call: LlmCall): AsyncGenerator<LlmEvent> {
  const res = await send(call);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf = (buf + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      // Lines starting with ":" are keep-alive comments; only data lines matter.
      const data = raw
        .split('\n')
        .filter(l => l.startsWith('data:'))
        .map(l => l.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      if (data === '[DONE]') return;
      let chunk: Record<string, any>;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) throw errorFor(503, chunk.error.message ?? 'DeepSeek failed mid-response.');
      const choice = chunk.choices?.[0];
      if (choice?.delta?.reasoning_content) yield { type: 'thinking' };
      if (typeof choice?.delta?.content === 'string' && choice.delta.content) yield { type: 'text', text: choice.delta.content };
      if (choice?.finish_reason) yield { type: 'stop', reason: STOP_REASONS[choice.finish_reason] ?? 'interrupted' };
      const u = chunk.usage;
      if (u) {
        yield {
          type: 'usage',
          usage: {
            inputTokens: u.prompt_tokens ?? 0,
            outputTokens: u.completion_tokens ?? 0,
            cacheHitTokens: u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0,
            cacheMissTokens: u.prompt_cache_miss_tokens ?? Math.max(0, (u.prompt_tokens ?? 0) - (u.prompt_cache_hit_tokens ?? 0)),
            reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? 0,
          },
        };
      }
    }
  }
}
