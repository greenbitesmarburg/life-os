import 'server-only';

/**
 * AI providers behind one interface. All are optional and configured with environment variables; the layer
 * (./index.ts) tries them in order and falls back to the next one on quota, timeout or invalid output.
 *
 *   gemini      GEMINI_API_KEY      (Google AI Studio free tier)        GEMINI_MODEL       default gemini-2.5-flash
 *   groq        GROQ_API_KEY        (Groq free tier, OpenAI-compatible) GROQ_MODEL         default llama-3.3-70b-versatile
 *   openrouter  OPENROUTER_API_KEY  (free ":free" models)               OPENROUTER_MODEL   default meta-llama/llama-3.3-70b-instruct:free
 *   ollama      OLLAMA_URL          (self-hosted, e.g. https://ollama.example.com)  OLLAMA_MODEL default llama3.1:8b
 *
 * Free tiers are limited and change over time. Each provider gets a conservative daily request budget
 * (<ID>_DAILY_LIMIT) for the whole app; adjust it to your plan. Nothing here assumes unlimited free AI.
 */
export type ProviderId = 'gemini' | 'groq' | 'openrouter' | 'ollama';

export interface AiCall { system?: string; prompt: string; json: boolean; timeoutMs: number; maxTokens?: number }
export interface AiRaw { text: string; inputTokens: number; outputTokens: number }

import { AiError } from './errors';
export { AiError };

export interface Provider {
  id: ProviderId;
  label: string;
  model: string;
  configured: boolean;
  dailyLimit: number;          // requests per day for the whole app
  /** true when the provider sends data to a third party (Ollama on your own server does not) */
  external: boolean;
  call(c: AiCall): Promise<AiRaw>;
}

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);

async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fn(ctrl.signal); } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError(e instanceof Error && e.name === 'AbortError' ? 'AI request timed out' : 'AI request failed', 'upstream');
  } finally { clearTimeout(timer); }
}

function gemini(): Provider {
  const key = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  return {
    id: 'gemini', label: 'Google Gemini', model, configured: Boolean(key), dailyLimit: num(process.env.GEMINI_DAILY_LIMIT, 200), external: true,
    call: (c) => withTimeout(c.timeoutMs, async (signal) => {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': key! },
        body: JSON.stringify({
          ...(c.system ? { systemInstruction: { parts: [{ text: c.system }] } } : {}),
          contents: [{ role: 'user', parts: [{ text: c.prompt }] }],
          generationConfig: { ...(c.json ? { responseMimeType: 'application/json' } : {}), temperature: 0.2, maxOutputTokens: c.maxTokens ?? 4096 },
        }),
      });
      if (res.status === 429) throw new AiError('Gemini free quota used up', 'quota');
      if (!res.ok) throw new AiError(`Gemini request failed (${res.status})`, 'upstream');
      const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } };
      const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      if (!text) throw new AiError('Gemini returned no text', 'invalid');
      return { text, inputTokens: body.usageMetadata?.promptTokenCount ?? 0, outputTokens: body.usageMetadata?.candidatesTokenCount ?? 0 };
    }),
  };
}

/** Groq, OpenRouter and Ollama all speak the OpenAI chat-completions format. */
function openAiCompatible(id: Exclude<ProviderId, 'gemini'>, label: string, base: string | undefined, key: string | undefined, model: string, dailyLimit: number, external: boolean, extraHeaders: Record<string, string> = {}): Provider {
  return {
    id, label, model, configured: Boolean(base && (key || id === 'ollama')), dailyLimit, external,
    call: (c) => withTimeout(c.timeoutMs, async (signal) => {
      const res = await fetch(`${base!.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST', signal,
        headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...extraHeaders },
        body: JSON.stringify({
          model, temperature: 0.2, max_tokens: c.maxTokens ?? 4096,
          ...(c.json ? { response_format: { type: 'json_object' } } : {}),
          messages: [...(c.system ? [{ role: 'system', content: c.system }] : []), { role: 'user', content: c.prompt + (c.json ? '\n\nRespond with a single JSON object only.' : '') }],
        }),
      });
      if (res.status === 429) throw new AiError(`${label} quota used up`, 'quota');
      if (!res.ok) throw new AiError(`${label} request failed (${res.status})`, 'upstream');
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      const text = body.choices?.[0]?.message?.content ?? '';
      if (!text) throw new AiError(`${label} returned no text`, 'invalid');
      return { text, inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0 };
    }),
  };
}

export function providers(): Provider[] {
  const all: Record<ProviderId, Provider> = {
    gemini: gemini(),
    groq: openAiCompatible('groq', 'Groq', 'https://api.groq.com/openai/v1', process.env.GROQ_API_KEY, process.env.GROQ_MODEL || 'llama-3.3-70b-versatile', num(process.env.GROQ_DAILY_LIMIT, 500), true),
    openrouter: openAiCompatible('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', process.env.OPENROUTER_API_KEY, process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free', num(process.env.OPENROUTER_DAILY_LIMIT, 50), true,
      { 'x-title': 'Life OS', ...(process.env.NEXT_PUBLIC_SITE_URL ? { 'http-referer': process.env.NEXT_PUBLIC_SITE_URL } : {}) }),
    ollama: openAiCompatible('ollama', 'Ollama (self-hosted)', process.env.OLLAMA_URL ? `${process.env.OLLAMA_URL.replace(/\/$/, '')}/v1` : undefined, process.env.OLLAMA_API_KEY, process.env.OLLAMA_MODEL || 'llama3.1:8b', num(process.env.OLLAMA_DAILY_LIMIT, 100000), false),
  };
  const order = (process.env.AI_PROVIDERS || 'gemini,groq,openrouter,ollama').split(',').map((s) => s.trim()).filter((s): s is ProviderId => s in all);
  return [...new Set(order)].map((id) => all[id]);
}

export function configuredProviders(): Provider[] {
  return providers().filter((p) => p.configured);
}
