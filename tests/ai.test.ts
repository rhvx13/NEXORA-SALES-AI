import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'test-token' } } }),
    },
  },
  SUPABASE_URL: 'https://project.test',
  SUPABASE_ANON_KEY: 'anon-key',
}));

import { callAi, generateAnalysis, generateMessage, generateOffer, fetchAiStatus } from '../src/lib/ai';

const lead = {
  id: 'lead-1',
  workspace_id: 'ws-1',
  campaign_id: null,
  source_id: null,
  business_name: 'Le Petit Bistro',
  category: 'Restaurant',
  country: 'France',
  city: 'Lyon',
  target_type: '',
  website: 'https://lepetitbistro.fr',
  email: 'contact@lepetitbistro.fr',
  phone: null,
  whatsapp: null,
  instagram_url: null,
  facebook_url: null,
  source_url: 'https://www.openstreetmap.org/node/1',
  discovery_date: '2026-12-21',
  verification_status: 'verified' as const,
  quality_score: 70,
  status: 'new' as const,
  notes: '',
  ai_analysis: null,
  analysis_method: null,
  opted_out: false,
  created_at: '2026-12-21T10:00:00Z',
  updated_at: '2026-12-21T10:00:00Z',
};

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AI client', () => {
  it('sends the user JWT to the edge function and never an OpenRouter key', async () => {
    const fn = mockFetch(200, { ok: true, data: { reply: 'Hello' }, model: 'free-model' });
    const result = await callAi<{ reply: string }>('suggest_reply', { workspace_id: 'ws-1' });
    expect(result.ok).toBe(true);
    expect(result.data?.reply).toBe('Hello');
    expect(result.model).toBe('free-model');
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://project.test/functions/v1/nexora-ai');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-token');
    expect(JSON.stringify(init)).not.toContain('OPENROUTER');
  });

  it('does not allow request payload to override the selected action', async () => {
    const fn = mockFetch(200, { ok: true, data: { reply: 'Hello' }, model: 'free-model' });
    await callAi('suggest_reply', { workspace_id: 'ws-1', action: 'generate_offer' });
    const [, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.action).toBe('suggest_reply');
  });

  it('parses AI status and free limits', async () => {
    mockFetch(200, {
      ok: true,
      configured: false,
      models: ['m1:free', 'm2:free'],
      message: 'not configured',
      limits: { perMinute: 12, perDay: 60, discoveryPerHour: 12 },
    });
    const status = await fetchAiStatus();
    expect(status.ok).toBe(true);
    expect(status.data?.configured).toBe(false);
    expect(status.data?.models).toEqual(['m1:free', 'm2:free']);
    expect(status.data?.limits.perMinute).toBe(12);
  });

  it('returns a clear error when no free model is available', async () => {
    mockFetch(503, { error: 'No free AI model completed the request.', code: 'MODEL_UNAVAILABLE' });
    const result = await callAi('generate_offer', { workspace_id: 'ws-1' });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('MODEL_UNAVAILABLE');
    expect(result.status).toBe(503);
    expect(result.error).toContain('No free AI model');
  });

  it('returns a clear error for an invalid AI response', async () => {
    mockFetch(502, { error: 'The AI model returned an invalid response.', code: 'INVALID_AI_RESPONSE' });
    const result = await callAi('generate_message', { workspace_id: 'ws-1' });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('INVALID_AI_RESPONSE');
  });

  it('surfaces rate limit responses', async () => {
    mockFetch(429, { error: 'Rate limit reached (12 AI requests per minute).', code: 'RATE_LIMITED' });
    const result = await callAi('analyze_lead', { workspace_id: 'ws-1' });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('RATE_LIMITED');
  });

  it('reports a network failure without crashing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const result = await callAi('analyze_lead', { workspace_id: 'ws-1' });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('NETWORK_ERROR');
  });
});

describe('generation with honest fallback', () => {
  it('uses AI output when the edge function succeeds', async () => {
    mockFetch(200, {
      ok: true,
      model: 'free-model',
      data: { summary: 'AI summary', business_category: 'Restaurant', observed_signals: [], likely_needs: ['x'], fit_reason: 'r', suggested_offer: 'o', missing_information: [], estimated_quality: 70, reasoning: 'why' },
    });
    const result = await generateAnalysis(lead, { name: 'QR menus', description: 'Menus' }, 'ws-1');
    expect(result.method).toBe('ai');
    expect(result.content.summary).toBe('AI summary');
    expect(result.notice).toBe('');
  });

  it('falls back to a labelled rule-based analysis when AI is not configured', async () => {
    mockFetch(503, { error: 'AI provider is not configured.', code: 'AI_NOT_CONFIGURED' });
    const result = await generateAnalysis(lead, { name: 'QR menus', description: 'Menus' }, 'ws-1');
    expect(result.method).toBe('rules');
    expect(result.content.method).toBe('rules');
    expect(result.notice).toContain('AI provider is not configured');
    expect(result.content.summary).toContain('Le Petit Bistro');
  });

  it('falls back to a template offer and keeps the exact entered price', async () => {
    mockFetch(503, { error: 'No free AI model completed the request.', code: 'MODEL_UNAVAILABLE' });
    const result = await generateOffer(
      { lead, serviceName: 'QR menus', serviceDescription: 'Menus', price: 390, currency: 'EUR', language: 'en', tone: 'professional', customerNeeds: '' },
      'ws-1',
      'lead-1',
    );
    expect(result.method).toBe('rules');
    expect(result.content.price_display).toContain('390 EUR');
    expect(result.notice).toContain('No free AI model');
  });

  it('falls back to a template message when AI returns invalid data', async () => {
    mockFetch(200, { ok: true, data: { body: '' }, model: 'free-model' });
    const result = await generateMessage(
      { lead, serviceName: 'QR menus', serviceDescription: '', channel: 'whatsapp', language: 'en', tone: 'direct' },
      'ws-1',
      'lead-1',
    );
    expect(result.method).toBe('rules');
    expect(result.content.body).toContain('Le Petit Bistro');
    expect(result.content.subject).toBe('');
  });
});
