// RUVANTIR SALES AI — server-side AI and lead discovery edge function.
// - Validates the user JWT and workspace membership on every request.
// - Keeps OPENROUTER_API_KEY in Supabase Edge Function secrets (never sent to the browser).
// - Uses free OpenRouter models only, with automatic model fallback and timeouts.
// - Rate limits and logs usage in ai_usage_logs.
// - Lead discovery uses public OpenStreetMap data (Nominatim + Overpass); it never invents businesses.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? '';
// Support one or several OpenRouter keys (OPENROUTER_API_KEY, OPENROUTER_API_KEY_1..20).
// If one key is rejected or rate-limited, the next key is tried automatically.
function loadOpenRouterKeys(): string[] {
  const keys: string[] = [];
  const add = (value: string | undefined) => {
    const key = (value ?? '').trim();
    if (key && !keys.includes(key)) keys.push(key);
  };
  add(Deno.env.get('OPENROUTER_API_KEY'));
  for (let i = 1; i <= 20; i += 1) add(Deno.env.get(`OPENROUTER_API_KEY_${i}`));
  return keys;
}
const OPENROUTER_KEYS = loadOpenRouterKeys();
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODELS = [
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-lightning:free',
  'z-ai/glm-5.3:free',
  'google/gemma-4-26b-a4b-it:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'prime-intellect/intellect-4:free',
  'scaledown/toolcall:free',
  'particle-ai/particle-1:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'recursive/flint-v1.1:free',
  'liquid/lfm-3-1.7b:free',
  'openrouter/free',
];
const MODELS = (Deno.env.get('OPENROUTER_MODELS') ?? '')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

// Keep paid model IDs out of the fallback chain, even when a secret is misconfigured.
const MODEL_CANDIDATES = MODELS.length > 0 ? MODELS : DEFAULT_MODELS;
const FREE_MODEL_CANDIDATES = MODEL_CANDIDATES.filter(
  (model) => model === 'openrouter/free' || model.endsWith(':free'),
);
const MODEL_LIST = FREE_MODEL_CANDIDATES.length > 0 ? FREE_MODEL_CANDIDATES : DEFAULT_MODELS;
const RATE_PER_MIN = Number(Deno.env.get('AI_RATE_LIMIT_PER_MIN') ?? '12');
const DEFAULT_DAILY_LIMIT = Number(Deno.env.get('AI_DAILY_LIMIT') ?? '60');
const DISCOVERY_PER_HOUR = Number(Deno.env.get('DISCOVERY_RATE_LIMIT_PER_HOUR') ?? '12');
const AI_TIMEOUT_MS = 15000;
const AI_TOTAL_BUDGET_MS = 30000;
let keyCursor = 0;
const MAX_BODY_BYTES = 24000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function cleanText(value: unknown, max = 2000): string {
  if (value === null || value === undefined) return '';
  return String(value).replaceAll('\u0000', '').trim().slice(0, max);
}

function toStringArray(value: unknown, max = 10): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => cleanText(v, 400))
    .filter(Boolean)
    .slice(0, max);
}

function clampInt(value: unknown, min = 0, max = 100): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

// ---------- Supabase REST helpers (act as the signed-in user, RLS applies) ----------
async function rest(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

async function restJson<T>(path: string, token: string): Promise<T | null> {
  const res = await rest(path, token);
  if (!res.ok) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function getUser(token: string): Promise<{ id: string; email?: string } | null> {
  if (!token) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as { id: string; email?: string };
  } catch {
    return null;
  }
}

async function isMember(workspaceId: string, userId: string, token: string): Promise<boolean> {
  const rows = await restJson<{ workspace_id: string }[]>(
    `workspace_members?select=workspace_id&workspace_id=eq.${encodeURIComponent(workspaceId)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
    token,
  );
  return Array.isArray(rows) && rows.length > 0;
}

async function logUsage(
  token: string,
  entry: {
    workspace_id: string;
    user_id: string;
    task: string;
    model: string;
    status: string;
    prompt_tokens?: number;
    completion_tokens?: number;
    latency_ms?: number;
    error?: string;
  },
): Promise<void> {
  try {
    await rest('ai_usage_logs', token, {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        workspace_id: entry.workspace_id,
        user_id: entry.user_id,
        task: entry.task,
        model: cleanText(entry.model, 160),
        status: entry.status,
        prompt_tokens: entry.prompt_tokens ?? 0,
        completion_tokens: entry.completion_tokens ?? 0,
        latency_ms: entry.latency_ms ?? 0,
        error: cleanText(entry.error, 500),
      }),
    });
  } catch {
    // Logging must never break the user request.
  }
}

async function countUsage(
  token: string,
  filters: string,
): Promise<number> {
  const rows = await restJson<{ id: string }[]>(
    `ai_usage_logs?select=id&${filters}&limit=1000`,
    token,
  );
  return Array.isArray(rows) ? rows.length : 0;
}

// ---------- Prompts and validation ----------
const BASE_SYSTEM = [
  'You are a careful sales assistant inside RUVANTIR SALES AI, a B2B prospecting tool.',
  'Use ONLY facts present in the JSON input. Never invent a business, person, email address, phone number, website, social profile, price, discount, guarantee, testimonial, customer name or business achievement.',
  'If a fact is missing, say it is not available. Do not guess.',
  'Write in the requested language and tone. Avoid spam-like wording, fake urgency, deceptive claims and pressure.',
  'Reply with a single valid JSON object only. No markdown, no code fences, no extra text.',
].join(' ');

const LANGUAGE_NAMES: Record<string, string> = { en: 'English', fr: 'French', ar: 'Arabic' };
const TONE_NAMES: Record<string, string> = {
  professional: 'professional',
  friendly: 'friendly and warm',
  direct: 'short and direct',
  formal: 'formal',
};

function promptFor(action: string, payload: Record<string, unknown>): { system: string; user: string; maxTokens: number } {
  const lead = (payload.lead ?? {}) as Record<string, unknown>;
  const leadFacts = {
    business_name: lead.business_name,
    category: lead.category,
    city: lead.city,
    country: lead.country,
    target_type: lead.target_type,
    website: lead.website ?? null,
    email: lead.email ?? null,
    phone: lead.phone ?? null,
    whatsapp: lead.whatsapp ?? null,
    instagram_url: lead.instagram_url ?? null,
    facebook_url: lead.facebook_url ?? null,
    source_url: lead.source_url ?? null,
    verification_status: lead.verification_status ?? null,
    notes: lead.notes ?? '',
  };

  if (action === 'analyze_lead') {
    return {
      system: BASE_SYSTEM,
      maxTokens: 900,
      user: JSON.stringify({
        task: 'analyze_lead',
        instructions: 'Analyze this prospect using only the stored facts and the offered service. Explain which signals are present and what is missing. estimated_quality must be 0-100 and must reflect only the available evidence. Return JSON with keys: summary (string), business_category (string), observed_signals (string[]), likely_needs (string[]), fit_reason (string), suggested_offer (string), missing_information (string[]), estimated_quality (number), reasoning (string).',
        lead: leadFacts,
        service: payload.service ?? {},
      }),
    };
  }

  if (action === 'generate_offer') {
    const price = typeof payload.price === 'number' && Number.isFinite(payload.price) ? payload.price : null;
    return {
      system: BASE_SYSTEM,
      maxTokens: 1100,
      user: JSON.stringify({
        task: 'generate_offer',
        instructions: 'Write a personalized commercial offer. Use exactly the given price and currency in price_display; never change the price, add discounts, free trials, guarantees, testimonials or business achievements. Benefits must be realistic outcomes of the described service, not promised results. Return JSON with keys: title (string), introduction (string), problem (string), solution (string), benefits (string[]), price_display (string), call_to_action (string).',
        lead: leadFacts,
        service_name: payload.service_name,
        service_description: payload.service_description,
        price,
        currency: payload.currency ?? 'EUR',
        customer_needs: payload.customer_needs ?? '',
        language: LANGUAGE_NAMES[String(payload.language)] ?? 'English',
        tone: TONE_NAMES[String(payload.tone)] ?? 'professional',
      }),
    };
  }

  if (action === 'generate_message') {
    return {
      system: BASE_SYSTEM,
      maxTokens: 700,
      user: JSON.stringify({
        task: 'generate_message',
        instructions: 'Write one personalized outreach message for the given channel. Refer only to verified prospect facts from the lead object. If a contact detail is missing, do not mention it. For email include a short subject; for whatsapp, instagram and facebook return subject as an empty string and keep the message under 120 words. Include a clear, respectful call to action and no pressure. Never include a price unless price is provided. Return JSON with keys: subject (string), body (string).',
        lead: leadFacts,
        service_name: payload.service_name,
        service_description: payload.service_description ?? '',
        channel: payload.channel,
        language: LANGUAGE_NAMES[String(payload.language)] ?? 'English',
        tone: TONE_NAMES[String(payload.tone)] ?? 'professional',
        price: payload.price ?? null,
        currency: payload.currency ?? 'EUR',
        offer_title: payload.offer_title ?? '',
      }),
    };
  }

  if (action === 'suggest_reply') {
    return {
      system: BASE_SYSTEM,
      maxTokens: 700,
      user: JSON.stringify({
        task: 'suggest_reply',
        instructions: 'Suggest a respectful reply draft to the prospect response. Do not commit to prices, dates, guarantees or facts that are not in the input. If the response is negative, acknowledge it and confirm no further follow-up. Return JSON with key: reply (string).',
        lead: leadFacts,
        response_type: payload.response_type,
        response_content: payload.response_content ?? '',
        service_name: payload.service_name,
        language: LANGUAGE_NAMES[String(payload.language)] ?? 'English',
        tone: TONE_NAMES[String(payload.tone)] ?? 'professional',
      }),
    };
  }

  if (action === 'draft_follow_up') {
    return {
      system: BASE_SYSTEM,
      maxTokens: 600,
      user: JSON.stringify({
        task: 'draft_follow_up',
        instructions: 'Draft a short, polite follow-up for a prospect who has not replied yet. Do not repeat the full first message. Do not pressure the prospect. For non-email channels leave subject empty. Return JSON with keys: subject (string), body (string).',
        lead: leadFacts,
        service_name: payload.service_name,
        channel: payload.channel,
        language: LANGUAGE_NAMES[String(payload.language)] ?? 'English',
        tone: TONE_NAMES[String(payload.tone)] ?? 'professional',
      }),
    };
  }

  throw new Error('Unsupported AI task');
}

function parseAiJson(text: string): unknown | null {
  if (!text) return null;
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const tryParse = (s: string): unknown | null => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  let parsed = tryParse(cleaned);
  if (parsed !== null) return parsed;
  const start = cleaned.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        parsed = tryParse(cleaned.slice(start, i + 1));
        break;
      }
    }
  }
  return parsed;
}

function normalizeAiData(action: string, parsed: unknown): Record<string, unknown> | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (action === 'analyze_lead') {
    const summary = cleanText(obj.summary, 1500);
    if (!summary) return null;
    return {
      summary,
      business_category: cleanText(obj.business_category, 120),
      observed_signals: toStringArray(obj.observed_signals),
      likely_needs: toStringArray(obj.likely_needs),
      fit_reason: cleanText(obj.fit_reason, 1200),
      suggested_offer: cleanText(obj.suggested_offer, 1200),
      missing_information: toStringArray(obj.missing_information),
      estimated_quality: clampInt(obj.estimated_quality, 0, 100),
      reasoning: cleanText(obj.reasoning, 1500),
    };
  }
  if (action === 'generate_offer') {
    const title = cleanText(obj.title, 200);
    const introduction = cleanText(obj.introduction, 2000);
    if (!title || !introduction) return null;
    return {
      title,
      introduction,
      problem: cleanText(obj.problem, 2000),
      solution: cleanText(obj.solution, 2000),
      benefits: toStringArray(obj.benefits, 8),
      price_display: cleanText(obj.price_display, 200),
      call_to_action: cleanText(obj.call_to_action, 600),
    };
  }
  if (action === 'generate_message' || action === 'draft_follow_up') {
    const body = cleanText(obj.body, 6000);
    if (!body) return null;
    if (action === 'generate_message' && body.length > 8000) return null;
    return { subject: cleanText(obj.subject, 250), body };
  }
  if (action === 'suggest_reply') {
    const reply = cleanText(obj.reply, 6000);
    if (!reply) return null;
    return { reply };
  }
  return null;
}

interface AiOutcome {
  ok: true;
  data: Record<string, unknown>;
  model: string;
  promptTokens: number;
  completionTokens: number;
}

interface AiFailure {
  ok: false;
  code: string;
  error: string;
  httpStatus: number;
  model: string;
}

async function runAiTask(
  action: string,
  payload: Record<string, unknown>,
): Promise<AiOutcome | AiFailure> {
  const { system, user, maxTokens } = promptFor(action, payload);
  const userContent = user.slice(0, 14000);
  let lastModel = '';
  let lastCode = 'MODEL_UNAVAILABLE';
  let lastError = 'No free AI model is available right now.';
  let authError = '';
  const deadline = Date.now() + AI_TOTAL_BUDGET_MS;
  const deadKeys = new Set<string>();
  const offset = OPENROUTER_KEYS.length > 0 ? keyCursor % OPENROUTER_KEYS.length : 0;
  keyCursor += 1;
  const orderedKeys = [...OPENROUTER_KEYS.slice(offset), ...OPENROUTER_KEYS.slice(0, offset)];

  models: for (const model of MODEL_LIST) {
    lastModel = model;
    for (const key of orderedKeys) {
      if (deadKeys.has(key)) continue;
      const remaining = deadline - Date.now();
      if (remaining < 4000) {
        lastCode = 'AI_TIMEOUT';
        lastError = 'The AI request ran out of time.';
        break models;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(AI_TIMEOUT_MS, remaining));
      try {
        const res = await fetch(OPENROUTER_URL, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://rhvx13.github.io/RUVANTIR-SALES-AI/',
            'X-Title': 'RUVANTIR SALES AI',
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: userContent },
            ],
            temperature: 0.4,
            max_tokens: maxTokens,
          }),
        });
        const text = await res.text();
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(text);
        } catch {
          body = {};
        }
        if (res.status === 401 || res.status === 403) {
          authError = 'An AI provider key was rejected.';
          deadKeys.add(key);
          lastCode = 'AI_AUTH_ERROR';
          lastError = 'The AI provider key was rejected.';
          continue;
        }
        if (!res.ok) {
          const errorObj = body.error as Record<string, unknown> | undefined;
        const metaRaw = cleanText((errorObj?.metadata as Record<string, unknown> | undefined)?.raw, 120);
        const providerError = cleanText(errorObj?.message ?? body.error, 300) + (metaRaw ? ` (${metaRaw})` : '');
          if (res.status === 429) {
            deadKeys.add(key);
            lastCode = 'MODEL_BUSY';
            lastError = providerError || 'Model is busy.';
            continue;
          }
          if (res.status === 404 || res.status >= 500 || res.status === 400) {
            lastCode = 'MODEL_UNAVAILABLE';
            lastError = providerError || `Model returned ${res.status}.`;
            break;
          }
          return {
            ok: false,
            code: 'AI_PROVIDER_ERROR',
            error: providerError || `AI provider error (${res.status}).`,
            httpStatus: 502,
            model,
          };
        }
        if (body.error) {
          lastCode = 'MODEL_UNAVAILABLE';
          lastError = cleanText((body.error as Record<string, unknown>).message ?? body.error, 300);
          break;
        }
        const choices = body.choices as { message?: { content?: string } }[] | undefined;
        const content = choices?.[0]?.message?.content ?? '';
        const parsed = parseAiJson(content);
        const normalised = normalizeAiData(action, parsed);
        if (!normalised) {
          lastCode = 'INVALID_AI_RESPONSE';
          lastError = 'The AI model returned an invalid response.';
          continue;
        }
        const usage = (body.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
        return {
          ok: true,
          data: normalised,
          model,
          promptTokens: Number(usage.prompt_tokens ?? 0) || 0,
          completionTokens: Number(usage.completion_tokens ?? 0) || 0,
        };
      } catch (err) {
        const isTimeout = err instanceof Error && err.name === 'AbortError';
        lastCode = isTimeout ? 'AI_TIMEOUT' : 'MODEL_UNAVAILABLE';
        lastError = isTimeout ? 'The AI model timed out.' : 'Could not reach the AI provider.';
        continue;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  const allKeysRejected = Boolean(authError) && (lastCode === 'AI_AUTH_ERROR' || deadKeys.size >= OPENROUTER_KEYS.length);
  return {
    ok: false,
    code: allKeysRejected ? 'AI_AUTH_ERROR' : lastCode,
    error: allKeysRejected
      ? 'All configured AI provider keys were rejected. Check the OpenRouter keys in Supabase secrets.'
      : `${lastError} No free AI model completed the request.`,
    httpStatus: allKeysRejected ? 502 : lastCode === 'INVALID_AI_RESPONSE' ? 502 : 503,
    model: lastModel,
  };
}

// ---------- Public map data discovery ----------
const CATEGORY_QUERIES: Record<string, string[]> = {
  restaurant: ['["amenity"="restaurant"]'],
  cafe: ['["amenity"="cafe"]'],
  fast_food: ['["amenity"="fast_food"]'],
  bakery: ['["shop"="bakery"]'],
  bar: ['["amenity"="bar"]'],
  ice_cream: ['["amenity"="ice_cream"]'],
  food: ['["amenity"="restaurant"]', '["amenity"="cafe"]', '["amenity"="fast_food"]', '["amenity"="bakery"]', '["amenity"="ice_cream"]'],
};

function safeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeUrl(value: unknown): string | null {
  const text = cleanText(value, 500);
  if (!text) return null;
  if (/^[a-z][a-z0-9+-]*:/i.test(text) && !/^https?:\/\//i.test(text)) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString().slice(0, 500);
  } catch {
    return null;
  }
}

function osmCategory(tags: Record<string, string>): string {
  const amenity = tags.amenity ?? '';
  const shop = tags.shop ?? '';
  if (amenity === 'restaurant') return 'Restaurant';
  if (amenity === 'cafe') return 'Cafe';
  if (amenity === 'fast_food') return 'Fast food';
  if (amenity === 'bar' || amenity === 'pub') return 'Bar';
  if (amenity === 'ice_cream') return 'Ice cream';
  if (shop === 'bakery') return 'Bakery';
  if (shop === 'pastry') return 'Pastry shop';
  if (shop === 'coffee') return 'Coffee shop';
  if (shop === 'confectionery') return 'Confectionery';
  if (amenity) return amenity.replace(/_/g, ' ');
  if (shop) return shop.replace(/_/g, ' ');
  return 'Local business';
}

interface GeoResult {
  display_name?: string;
  boundingbox?: string[];
  address?: Record<string, string>;
}

// Explicit AbortController timeout: works in every edge runtime version.
function timeoutSignal(ms: number): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

const geoDiagnostics: string[] = [];

async function geocodeWithNominatim(q: string): Promise<GeoResult | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({
      q,
      format: 'json',
      limit: '1',
      addressdetails: '1',
    }).toString()}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'NexoraSalesAI/1.0 (public-data lead discovery)',
        'Accept-Language': 'en',
      },
      signal: timeoutSignal(12000),
    });
    if (!res.ok) {
      geoDiagnostics.push(`nominatim HTTP ${res.status}`);
      return null;
    }
    const data = (await res.json()) as GeoResult[];
    if (Array.isArray(data) && data.length > 0 && data[0].boundingbox?.length === 4) return data[0];
    geoDiagnostics.push('nominatim returned no bounding box');
  } catch (err) {
    geoDiagnostics.push(`nominatim error: ${err instanceof Error ? err.name : 'unknown'}`);
  }
  return null;
}

// Photon (Komoot) is a free OpenStreetMap geocoder used as a fallback when Nominatim
// is rate-limited or blocked from the server region.
async function geocodeWithPhoton(q: string): Promise<GeoResult | null> {
  try {
    const url = `https://photon.komoot.io/api/?${new URLSearchParams({ q, limit: '1', lang: 'en' }).toString()}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'NexoraSalesAI/1.0 (public-data lead discovery)' },
      signal: timeoutSignal(12000),
    });
    if (!res.ok) {
      geoDiagnostics.push(`photon HTTP ${res.status}`);
      return null;
    }
    const data = (await res.json()) as {
      features?: { properties?: Record<string, unknown>; geometry?: { coordinates?: number[] } }[];
    };
    const props = data.features?.[0]?.properties;
    const extent = props?.extent as unknown;
    if (!props || !Array.isArray(extent) || extent.length !== 4) return null;
    const west = Number(extent[0]);
    const north = Number(extent[1]);
    const east = Number(extent[2]);
    const south = Number(extent[3]);
    if (![west, north, east, south].every((n) => Number.isFinite(n))) return null;
    const name = cleanText(props.name, 120);
    const city = cleanText(props.city ?? props.town ?? props.village ?? props.name, 120);
    const state = cleanText(props.state, 120);
    const country = cleanText(props.country, 120);
    return {
      display_name: [name, city, state, country].filter(Boolean).join(', '),
      boundingbox: [String(south), String(north), String(west), String(east)],
      address: { city, country },
    };
  } catch (err) {
    geoDiagnostics.push(`photon error: ${err instanceof Error ? err.name : 'unknown'}`);
    return null;
  }
}

async function geocode(city: string, country: string): Promise<GeoResult | null> {
  geoDiagnostics.length = 0;
  const queries = [country ? `${city}, ${country}` : city, city];
  for (const q of queries) {
    const nominatim = await geocodeWithNominatim(q);
    if (nominatim) return nominatim;
    const photon = await geocodeWithPhoton(q);
    if (photon) return photon;
  }
  return null;
}

interface OsmElement {
  type: string;
  id: number;
  tags?: Record<string, string>;
}

async function fetchOverpass(query: string): Promise<OsmElement[] | null> {
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];
  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'NexoraSalesAI/1.0 (public-data lead discovery)',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: timeoutSignal(30000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { elements?: OsmElement[] };
      if (Array.isArray(data.elements)) return data.elements;
    } catch {
      // try next endpoint
    }
  }
  return null;
}

async function discoverLeads(payload: Record<string, unknown>) {
  const city = cleanText(payload.city, 100);
  const country = cleanText(payload.country, 100);
  const category = cleanText(payload.category, 40).toLowerCase();
  const targetType = cleanText(payload.target_type, 120);
  const keywords = cleanText(payload.keywords, 140);
  if (city.length < 2) {
    return { error: 'Enter a city to search public map data.', code: 'VALIDATION_ERROR', httpStatus: 400 };
  }
  const geo = await geocode(city, country);
  if (!geo?.boundingbox) {
    return {
      error: `Could not locate "${city}${country ? `, ${country}` : ''}" with the free public geocoding services. Check the spelling or try a larger city.`,
      code: 'GEOCODE_FAILED',
      httpStatus: 404,
      detail: geoDiagnostics.slice(0, 4).join(' | '),
    };
  }
  const [south, north, west, east] = geo.boundingbox;
  const bbox = `${south},${west},${north},${east}`;
  let filters = CATEGORY_QUERIES[category];
  if (!filters) {
    if (!keywords) {
      return {
        error: 'Choose a listed business category, or add a keyword to search by business name.',
        code: 'VALIDATION_ERROR',
        httpStatus: 400,
      };
    }
    filters = [`["name"~"${safeRegex(keywords.split(',')[0].trim())}",i]`];
  }
  const parts = filters.map((f) => `nwr${f}(${bbox});`).join('\n');
  const query = `[out:json][timeout:25];\n(\n${parts}\n);\nout center tags 80;`;

  const elements = await fetchOverpass(query);
  if (!elements) {
    return {
      error: 'The public map data service is temporarily unavailable. Try again in a minute, or add leads manually.',
      code: 'SOURCE_UNAVAILABLE',
      httpStatus: 503,
    };
  }

  const keywordList = keywords
    .toLowerCase()
    .split(/[,;]+/)
    .map((k) => k.trim())
    .filter(Boolean);
  const address = geo.address ?? {};
  const resolvedCity =
    address.city || address.town || address.village || address.municipality || address.county || city;
  const resolvedCountry = address.country || country;

  let skippedNoName = 0;
  const leads: Record<string, unknown>[] = [];
  const seen = new Set<string>();

  for (const el of elements) {
    const tags = el.tags ?? {};
    const name = cleanText(tags.name || tags['name:en'] || tags.brand, 200);
    if (!name) {
      skippedNoName += 1;
      continue;
    }
    if (keywordList.length > 0) {
      const haystack = `${name} ${tags.cuisine ?? ''} ${tags.description ?? ''} ${osmCategory(tags)}`.toLowerCase();
      if (!keywordList.some((k) => haystack.includes(k))) continue;
    }
    const key = `${name.toLowerCase()}|${resolvedCity.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const website = normalizeUrl(tags.website || tags['contact:website'] || tags.url);
    let instagram = normalizeUrl(tags['contact:instagram'] || tags.instagram);
    let facebook = normalizeUrl(tags['contact:facebook'] || tags.facebook);
    if (!instagram && website && /instagram\.com/i.test(website)) instagram = website;
    if (!facebook && website && /facebook\.com/i.test(website)) facebook = website;
    const email = cleanText(tags.email || tags['contact:email'], 254).toLowerCase();
    const phone = cleanText(tags.phone || tags['contact:phone'] || tags['contact:mobile'], 60);
    const whatsapp = cleanText(tags['contact:whatsapp'] || tags.whatsapp, 60);

    const addressParts = [
      [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' '),
      tags['addr:postcode'],
      tags['addr:city'] || resolvedCity,
    ].filter(Boolean);
    const noteParts: string[] = [];
    if (addressParts.length > 0) noteParts.push(`Address: ${addressParts.join(', ')}`);
    if (tags.cuisine) noteParts.push(`Cuisine: ${tags.cuisine}`);
    if (tags.opening_hours) noteParts.push(`Opening hours: ${tags.opening_hours}`);
    if (tags['addr:district']) noteParts.push(`District: ${tags['addr:district']}`);

    leads.push({
      business_name: name,
      category: cleanText(tags.amenity || tags.shop || category || 'Local business', 100),
      country: resolvedCountry,
      city: resolvedCity,
      target_type: targetType,
      website,
      email: email || null,
      phone: phone || null,
      whatsapp: whatsapp || null,
      instagram_url: instagram,
      facebook_url: facebook,
      source_url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      discovery_date: new Date().toISOString().slice(0, 10),
      verification_status: 'unverified',
      notes: noteParts.join(' | ').slice(0, 1000),
      quality_score: 0,
      status: 'new',
    });
    if (leads.length >= 40) break;
  }

  return {
    data: {
      leads,
      geocoded: geo.display_name || `${city}, ${country}`,
      total_found: elements.length,
      skipped_no_name: skippedNoName,
      source: 'OpenStreetMap',
    },
  };
}

// ---------- Request handling ----------
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });

  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  const user = await getUser(token);
  if (!user) return json(401, { error: 'Please sign in again.', code: 'NOT_AUTHENTICATED' });

  const rawBody = await req.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return json(413, { error: 'Request is too large.', code: 'PAYLOAD_TOO_LARGE' });
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return json(400, { error: 'Invalid JSON request.', code: 'INVALID_JSON' });
  }

  const action = cleanText(body.action, 40);
  const workspaceId = cleanText(body.workspace_id, 64);
  const limits = { perMinute: RATE_PER_MIN, perDay: DEFAULT_DAILY_LIMIT, discoveryPerHour: DISCOVERY_PER_HOUR };

  if (action === 'status') {
    return json(200, {
      ok: true,
      configured: OPENROUTER_KEYS.length > 0,
      keys: OPENROUTER_KEYS.length,
      models: MODEL_LIST,
      message: OPENROUTER_KEYS.length > 0
        ? `AI provider is configured with ${OPENROUTER_KEYS.length} OpenRouter key${OPENROUTER_KEYS.length === 1 ? '' : 's'} and ${MODEL_LIST.length} free model${MODEL_LIST.length === 1 ? '' : 's'}, with automatic key and model fallback.`
        : 'AI provider is not configured. Add OPENROUTER_API_KEY to the Supabase Edge Function secrets. The app will use clearly labelled rule-based draft templates until then.',
      limits,
    });
  }

  if (!workspaceId) return json(400, { error: 'workspace_id is required.', code: 'VALIDATION_ERROR' });
  if (!(await isMember(workspaceId, user.id, token))) {
    return json(403, { error: 'You do not have access to this workspace.', code: 'FORBIDDEN' });
  }

  if (action === 'discover_leads') {
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const recent = await countUsage(
      token,
      `user_id=eq.${user.id}&task=eq.discovery&created_at=gte.${encodeURIComponent(hourAgo)}`,
    );
    if (recent >= DISCOVERY_PER_HOUR) {
      return json(429, {
        error: `Discovery limit reached (${DISCOVERY_PER_HOUR} searches per hour on the free public data source). Try again later.`,
        code: 'RATE_LIMITED',
      });
    }
    const started = Date.now();
    const result = await discoverLeads(body);
    const latency = Date.now() - started;
    if ('error' in result && result.error) {
      await logUsage(token, {
        workspace_id: workspaceId,
        user_id: user.id,
        task: 'discovery',
        model: 'openstreetmap',
        status: 'error',
        latency_ms: latency,
        error: result.code ?? 'error',
      });
      return json(result.httpStatus ?? 500, { error: result.error, code: result.code ?? 'DISCOVERY_ERROR', detail: (result as { detail?: string }).detail ?? '' });
    }
    await logUsage(token, {
      workspace_id: workspaceId,
      user_id: user.id,
      task: 'discovery',
      model: 'openstreetmap',
      status: 'success',
      latency_ms: latency,
    });
    return json(200, { ok: true, ...result.data });
  }

  if (!['analyze_lead', 'generate_offer', 'generate_message', 'suggest_reply', 'draft_follow_up'].includes(action)) {
    return json(400, { error: 'Unsupported action.', code: 'VALIDATION_ERROR' });
  }

  // Validate AI input sizes before calling the provider.
  const lead = (body.lead ?? {}) as Record<string, unknown>;
  if (action === 'generate_offer') {
    if (!cleanText(body.service_name, 200)) {
      return json(400, { error: 'Service name is required.', code: 'VALIDATION_ERROR' });
    }
  }
  if (!lead || typeof lead !== 'object' || !cleanText(lead.business_name, 200)) {
    return json(400, { error: 'A lead with a business name is required.', code: 'VALIDATION_ERROR' });
  }
  if (action === 'generate_message' || action === 'draft_follow_up') {
    if (!['email', 'whatsapp', 'instagram', 'facebook'].includes(String(body.channel))) {
      return json(400, { error: 'Unsupported channel.', code: 'VALIDATION_ERROR' });
    }
  }

  const minuteAgo = new Date(Date.now() - 60_000).toISOString();
  const usedMinute = await countUsage(
    token,
    `user_id=eq.${user.id}&created_at=gte.${encodeURIComponent(minuteAgo)}&status=in.(success,error,invalid_response,model_unavailable,ai_timeout)`,
  );
  if (usedMinute >= RATE_PER_MIN) {
    return json(429, {
      error: `Rate limit reached (${RATE_PER_MIN} AI requests per minute). Wait a minute and try again.`,
      code: 'RATE_LIMITED',
    });
  }

  const settingsRows = await restJson<{ daily_ai_limit: number; ai_enabled: boolean }[]>(
    `automation_settings?select=daily_ai_limit,ai_enabled&workspace_id=eq.${encodeURIComponent(workspaceId)}&limit=1`,
    token,
  );
  const settings = settingsRows?.[0];
  if (settings && settings.ai_enabled === false) {
    return json(403, { error: 'AI features are disabled in workspace settings.', code: 'AI_DISABLED' });
  }
  const dailyLimit = settings?.daily_ai_limit ?? DEFAULT_DAILY_LIMIT;
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const usedDay = await countUsage(
    token,
    `workspace_id=eq.${encodeURIComponent(workspaceId)}&created_at=gte.${encodeURIComponent(dayStart.toISOString())}&status=in.(success,error,invalid_response,model_unavailable,ai_timeout)`,
  );
  if (usedDay >= dailyLimit) {
    return json(429, {
      error: `Daily AI limit reached (${dailyLimit} requests). You can raise the limit in Settings or try again tomorrow (UTC).`,
      code: 'RATE_LIMITED',
    });
  }

  if (OPENROUTER_KEYS.length === 0) {
    await logUsage(token, {
      workspace_id: workspaceId,
      user_id: user.id,
      task: action,
      model: '',
      status: 'not_configured',
      error: 'OPENROUTER_API_KEY is not set',
    });
    return json(503, {
      error: 'AI provider is not configured. Add OPENROUTER_API_KEY to the Supabase Edge Function secrets. A rule-based template will be used as a fallback.',
      code: 'AI_NOT_CONFIGURED',
    });
  }

  const started = Date.now();
  const outcome = await runAiTask(action, body);
  const latency = Date.now() - started;

  if (!outcome.ok) {
    await logUsage(token, {
      workspace_id: workspaceId,
      user_id: user.id,
      task: action,
      model: outcome.model,
      status: outcome.code === 'INVALID_AI_RESPONSE' ? 'invalid_response' : outcome.code === 'AI_TIMEOUT' ? 'ai_timeout' : 'model_unavailable',
      latency_ms: latency,
      error: outcome.code,
    });
    return json(outcome.httpStatus, { error: outcome.error, code: outcome.code, model: outcome.model });
  }

  await logUsage(token, {
    workspace_id: workspaceId,
    user_id: user.id,
    task: action,
    model: outcome.model,
    status: 'success',
    prompt_tokens: outcome.promptTokens,
    completion_tokens: outcome.completionTokens,
    latency_ms: latency,
  });

  return json(200, { ok: true, data: outcome.data, model: outcome.model });
});
