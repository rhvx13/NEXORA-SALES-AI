import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from './supabase';
import type { LeadAnalysis, MessageContent, OfferContent } from './types';
import {
  ruleBasedAnalysis,
  ruleBasedFollowUp,
  ruleBasedMessage,
  ruleBasedOffer,
  ruleBasedReply,
  type LeadLike,
  type MessageInputs,
  type OfferInputs,
  type ServiceLike,
} from './templates';
import type { Language, Lead, ResponseType, Tone } from './types';

export interface InstagramStatus {
  configured: boolean;
  can_send: boolean;
  can_receive: boolean;
  token_set: boolean;
  account_id_set: boolean;
  verify_token_set: boolean;
  app_secret_set: boolean;
  webhook_url: string;
  window_hours: number;
}

export interface AiStatus {
  configured: boolean;
  keys?: number;
  models: string[];
  message: string;
  limits: { perMinute: number; perDay: number; discoveryPerHour: number };
  instagram?: InstagramStatus;
}

export type AiAction =
  | 'status'
  | 'analyze_lead'
  | 'generate_offer'
  | 'generate_message'
  | 'suggest_reply'
  | 'draft_follow_up'
  | 'discover_leads'
  | 'send_instagram_message'
  | 'assistant_chat';

interface RawAiResponse<T> {
  ok?: boolean;
  data?: T;
  error?: string;
  code?: string;
  model?: string;
  configured?: boolean;
  models?: string[];
  keys?: number;
  message?: string;
  limits?: AiStatus['limits'];
  instagram?: InstagramStatus;
  candidates?: unknown;
  [key: string]: unknown;
}

export interface AiCallResult<T> {
  ok: boolean;
  data?: T;
  status: number;
  code: string;
  error: string;
  model: string;
  raw?: RawAiResponse<T>;
}

export async function callAi<T = unknown>(
  action: AiAction,
  payload: Record<string, unknown> = {},
): Promise<AiCallResult<T>> {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) {
    return { ok: false, status: 401, code: 'NOT_AUTHENTICATED', error: 'Please sign in again.', model: '' };
  }
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/nexora-ai`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...payload, action }),
    });
    let json: RawAiResponse<T> = {};
    try {
      json = (await res.json()) as RawAiResponse<T>;
    } catch {
      json = {};
    }
    if (!res.ok || json.error) {
      return {
        ok: false,
        status: res.status,
        code: json.code || `HTTP_${res.status}`,
        error: json.error || 'The AI service could not complete the request.',
        model: json.model || '',
        raw: json,
      };
    }
    return {
      ok: true,
      data: (json.data ?? (json as unknown as T)),
      status: res.status,
      code: 'OK',
      error: '',
      model: json.model || '',
      raw: json,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: 'Could not reach the AI service. Check your connection and try again.',
      model: '',
    };
  }
}

export async function fetchAiStatus(): Promise<AiCallResult<AiStatus>> {
  const result = await callAi<AiStatus>('status', {});
  if (result.ok && result.raw) {
    const raw = result.raw as RawAiResponse<AiStatus>;
    return {
      ...result,
      data: {
        configured: Boolean(raw.configured),
        keys: typeof raw.keys === 'number' ? raw.keys : undefined,
        models: Array.isArray(raw.models) ? raw.models : [],
        message: raw.message || '',
        limits: raw.limits ?? { perMinute: 12, perDay: 60, discoveryPerHour: 12 },
        instagram: raw.instagram,
      },
    };
  }
  return result;
}

export interface InstagramSendResult {
  sent: boolean;
  message_id: string;
  recipient?: string;
}

export async function sendInstagramMessage(
  workspaceId: string,
  messageId: string,
): Promise<AiCallResult<InstagramSendResult>> {
  return callAi<InstagramSendResult>('send_instagram_message', {
    workspace_id: workspaceId,
    message_id: messageId,
  });
}

export interface AssistantTurn {
  role: 'user' | 'assistant';
  content: string;
}

export type AssistantAction =
  | { type: 'search_public_leads'; city: string; country: string; category: string; keywords: string; target_type: string }
  | { type: 'create_lead'; lead: Record<string, string> }
  | { type: 'update_lead'; lead_id: string; updates: Record<string, string> }
  | {
      type: 'create_message';
      lead_id: string;
      channel: 'email' | 'whatsapp' | 'instagram' | 'facebook';
      language: 'en' | 'fr' | 'ar';
      tone: 'professional' | 'friendly' | 'direct' | 'formal';
      subject: string;
      body: string;
    };

export async function askAssistant(
  workspaceId: string,
  messages: AssistantTurn[],
): Promise<AiCallResult<{ reply: string; action?: AssistantAction | null }>> {
  return callAi<{ reply: string; action?: AssistantAction | null }>('assistant_chat', {
    workspace_id: workspaceId,
    messages,
  });
}

// ---------- Orchestrators with honest rule-based fallback ----------

export interface GenerationResult<T> {
  content: T;
  method: 'ai' | 'rules';
  model: string;
  notice: string;
}

function fallbackNotice(result: AiCallResult<unknown>): string {
  if (result.code === 'AI_NOT_CONFIGURED') {
    return 'AI provider is not configured, so this draft was created with rule-based templates. Add an OpenRouter key (OPENROUTER_API_KEY) to the Supabase project secrets to enable AI.';
  }
  if (result.code === 'RATE_LIMITED') return `${result.error} A rule-based draft was created instead.`;
  return `AI is unavailable (${result.error}) A rule-based draft was created instead.`;
}

export async function generateAnalysis(
  lead: Lead | LeadLike,
  service: ServiceLike | null,
  workspaceId: string,
): Promise<GenerationResult<LeadAnalysis>> {
  const result = await callAi<LeadAnalysis>('analyze_lead', {
    workspace_id: workspaceId,
    lead,
    service,
  });
  if (result.ok && result.data && typeof result.data.summary === 'string') {
    return { content: { ...result.data, method: 'ai' }, method: 'ai', model: result.model, notice: '' };
  }
  return { content: ruleBasedAnalysis(lead, service), method: 'rules', model: '', notice: fallbackNotice(result) };
}

export async function generateOffer(
  inputs: OfferInputs,
  workspaceId: string,
  leadId: string,
): Promise<GenerationResult<OfferContent>> {
  const result = await callAi<OfferContent>('generate_offer', {
    workspace_id: workspaceId,
    lead_id: leadId,
    lead: inputs.lead,
    service_name: inputs.serviceName,
    service_description: inputs.serviceDescription,
    price: inputs.price,
    currency: inputs.currency,
    language: inputs.language,
    tone: inputs.tone,
    customer_needs: inputs.customerNeeds,
  });
  if (result.ok && result.data && typeof result.data.title === 'string') {
    return { content: result.data, method: 'ai', model: result.model, notice: '' };
  }
  return { content: ruleBasedOffer(inputs), method: 'rules', model: '', notice: fallbackNotice(result) };
}

export async function generateMessage(
  inputs: MessageInputs,
  workspaceId: string,
  leadId: string,
  offerId?: string | null,
): Promise<GenerationResult<MessageContent>> {
  const result = await callAi<MessageContent>('generate_message', {
    workspace_id: workspaceId,
    lead_id: leadId,
    offer_id: offerId ?? null,
    lead: inputs.lead,
    service_name: inputs.serviceName,
    service_description: inputs.serviceDescription ?? '',
    channel: inputs.channel,
    language: inputs.language,
    tone: inputs.tone,
    price: inputs.price ?? null,
    currency: inputs.currency ?? 'EUR',
    offer_title: inputs.offerTitle ?? '',
  });
  if (result.ok && result.data && typeof result.data.body === 'string' && result.data.body.trim()) {
    return { content: { subject: result.data.subject ?? '', body: result.data.body }, method: 'ai', model: result.model, notice: '' };
  }
  return { content: ruleBasedMessage(inputs), method: 'rules', model: '', notice: fallbackNotice(result) };
}

export async function generateReply(
  inputs: {
    lead: LeadLike;
    responseType: ResponseType;
    responseContent: string;
    serviceName: string;
    language: Language;
    tone: Tone;
  },
  workspaceId: string,
  leadId: string,
  responseId: string,
): Promise<GenerationResult<string>> {
  const result = await callAi<{ reply: string }>('suggest_reply', {
    workspace_id: workspaceId,
    lead_id: leadId,
    response_id: responseId,
    lead: inputs.lead,
    response_type: inputs.responseType,
    response_content: inputs.responseContent,
    service_name: inputs.serviceName,
    language: inputs.language,
    tone: inputs.tone,
  });
  if (result.ok && result.data && typeof result.data.reply === 'string' && result.data.reply.trim()) {
    return { content: result.data.reply, method: 'ai', model: result.model, notice: '' };
  }
  return {
    content: ruleBasedReply(inputs),
    method: 'rules',
    model: '',
    notice: fallbackNotice(result),
  };
}

export async function generateFollowUp(
  inputs: MessageInputs,
  workspaceId: string,
  leadId: string,
): Promise<GenerationResult<MessageContent>> {
  const result = await callAi<MessageContent>('draft_follow_up', {
    workspace_id: workspaceId,
    lead_id: leadId,
    lead: inputs.lead,
    service_name: inputs.serviceName,
    channel: inputs.channel,
    language: inputs.language,
    tone: inputs.tone,
  });
  if (result.ok && result.data && typeof result.data.body === 'string' && result.data.body.trim()) {
    return { content: { subject: result.data.subject ?? '', body: result.data.body }, method: 'ai', model: result.model, notice: '' };
  }
  return { content: ruleBasedFollowUp(inputs), method: 'rules', model: '', notice: fallbackNotice(result) };
}

