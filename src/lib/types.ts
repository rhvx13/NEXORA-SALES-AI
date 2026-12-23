export type LeadStatus =
  | 'new'
  | 'analyzed'
  | 'qualified'
  | 'offer_prepared'
  | 'awaiting_approval'
  | 'approved'
  | 'contacted'
  | 'response_received'
  | 'interested'
  | 'negotiation'
  | 'converted'
  | 'not_interested'
  | 'archived';

export const LEAD_STATUSES: LeadStatus[] = [
  'new',
  'analyzed',
  'qualified',
  'offer_prepared',
  'awaiting_approval',
  'approved',
  'contacted',
  'response_received',
  'interested',
  'negotiation',
  'converted',
  'not_interested',
  'archived',
];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: 'New',
  analyzed: 'Analyzed',
  qualified: 'Qualified',
  offer_prepared: 'Offer Prepared',
  awaiting_approval: 'Awaiting Approval',
  approved: 'Approved',
  contacted: 'Contacted',
  response_received: 'Response Received',
  interested: 'Interested',
  negotiation: 'Negotiation',
  converted: 'Converted',
  not_interested: 'Not Interested',
  archived: 'Archived',
};

export type BadgeTone = 'neutral' | 'info' | 'primary' | 'violet' | 'success' | 'warning' | 'danger';

export const LEAD_STATUS_TONE: Record<LeadStatus, BadgeTone> = {
  new: 'info',
  analyzed: 'info',
  qualified: 'primary',
  offer_prepared: 'violet',
  awaiting_approval: 'warning',
  approved: 'primary',
  contacted: 'primary',
  response_received: 'violet',
  interested: 'success',
  negotiation: 'violet',
  converted: 'success',
  not_interested: 'danger',
  archived: 'neutral',
};

export type MessageChannel = 'email' | 'whatsapp' | 'instagram' | 'facebook';
export const MESSAGE_CHANNELS: MessageChannel[] = ['email', 'whatsapp', 'instagram', 'facebook'];
export const CHANNEL_LABELS: Record<MessageChannel, string> = {
  email: 'Email',
  whatsapp: 'WhatsApp',
  instagram: 'Instagram DM',
  facebook: 'Facebook',
};

export type MessageStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'sent' | 'manual_sent' | 'cancelled';
export const MESSAGE_STATUS_LABELS: Record<MessageStatus, string> = {
  draft: 'Draft',
  pending_approval: 'Pending approval',
  approved: 'Approved',
  rejected: 'Rejected',
  sent: 'Sent',
  manual_sent: 'Manually sent',
  cancelled: 'Cancelled',
};
export const MESSAGE_STATUS_TONE: Record<MessageStatus, BadgeTone> = {
  draft: 'neutral',
  pending_approval: 'warning',
  approved: 'primary',
  rejected: 'danger',
  sent: 'success',
  manual_sent: 'success',
  cancelled: 'neutral',
};

export type Language = 'en' | 'fr' | 'ar';
export const LANGUAGES: { value: Language; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'Français' },
  { value: 'ar', label: 'العربية' },
];

export type Tone = 'professional' | 'friendly' | 'direct' | 'formal';
export const TONES: { value: Tone; label: string }[] = [
  { value: 'professional', label: 'Professional' },
  { value: 'friendly', label: 'Friendly' },
  { value: 'direct', label: 'Short and direct' },
  { value: 'formal', label: 'Formal' },
];

export type ResponseType = 'positive' | 'negative' | 'no_response' | 'more_info' | 'meeting_request' | 'purchase_interest';
export const RESPONSE_TYPES: { value: ResponseType; label: string }[] = [
  { value: 'positive', label: 'Positive response' },
  { value: 'negative', label: 'Negative response' },
  { value: 'no_response', label: 'No response' },
  { value: 'more_info', label: 'Request for more information' },
  { value: 'meeting_request', label: 'Request for a meeting' },
  { value: 'purchase_interest', label: 'Interested in purchasing' },
];
export const RESPONSE_LABELS: Record<ResponseType, string> = Object.fromEntries(
  RESPONSE_TYPES.map((r) => [r.value, r.label]),
) as Record<ResponseType, string>;

export type FollowUpStatus = 'pending' | 'completed' | 'cancelled' | 'skipped';
export const FOLLOWUP_STATUS_LABELS: Record<FollowUpStatus, string> = {
  pending: 'Pending',
  completed: 'Completed',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
};

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  company: string;
  phone: string;
  language: Language;
  created_at: string;
  updated_at: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface Service {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  default_price: number | null;
  currency: string;
  language: Language;
  tone: Tone;
  created_at: string;
  updated_at: string;
}

export interface Campaign {
  id: string;
  workspace_id: string;
  service_id: string | null;
  name: string;
  category: string;
  country: string;
  city: string;
  target_type: string;
  keywords: string;
  status: 'active' | 'paused' | 'archived';
  budget: number | null;
  target_languages: Language[];
  business_types: string[];
  max_leads: number | null;
  max_outreach_attempts: number;
  pause_conditions: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeadAnalysis {
  summary: string;
  business_category: string;
  observed_signals: string[];
  likely_needs: string[];
  fit_reason: string;
  suggested_offer: string;
  missing_information: string[];
  estimated_quality: number;
  reasoning: string;
  method?: 'ai' | 'rules';
}

export interface Lead {
  id: string;
  workspace_id: string;
  campaign_id: string | null;
  source_id: string | null;
  business_name: string;
  category: string;
  country: string;
  city: string;
  target_type: string;
  website: string | null;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  instagram_url: string | null;
  facebook_url: string | null;
  source_url: string | null;
  discovery_date: string;
  verification_status: 'unverified' | 'partial' | 'verified';
  quality_score: number;
  status: LeadStatus;
  notes: string;
  ai_analysis: LeadAnalysis | null;
  analysis_method: 'ai' | 'rules' | null;
  opted_out: boolean;
  dedupe_key?: string;
  created_at: string;
  updated_at: string;
}

export interface LeadNote {
  id: string;
  workspace_id: string;
  lead_id: string;
  user_id: string | null;
  content: string;
  created_at: string;
}

export interface LeadActivity {
  id: string;
  workspace_id: string;
  lead_id: string;
  user_id: string | null;
  activity_type: string;
  description: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Offer {
  id: string;
  workspace_id: string;
  lead_id: string;
  service_id: string | null;
  title: string;
  introduction: string;
  problem: string;
  solution: string;
  benefits: string[];
  price: number | null;
  currency: string;
  price_display: string;
  call_to_action: string;
  customer_needs: string;
  language: Language;
  tone: Tone;
  status: 'draft' | 'saved';
  generated_by: 'ai' | 'template' | 'manual';
  created_at: string;
  updated_at: string;
}

export interface OutreachMessage {
  id: string;
  workspace_id: string;
  lead_id: string;
  offer_id: string | null;
  channel: MessageChannel;
  language: Language;
  tone: Tone;
  subject: string;
  body: string;
  status: MessageStatus;
  generated_at: string;
  proposed_send_date: string | null;
  approved_at: string | null;
  approved_by: string | null;
  rejected_at: string | null;
  sent_at: string | null;
  sent_by: string | null;
  send_notes: string;
  generated_by: 'ai' | 'template' | 'manual';
  created_at: string;
  updated_at: string;
  lead?: Pick<Lead, 'id' | 'business_name' | 'email' | 'phone' | 'whatsapp' | 'instagram_url' | 'facebook_url' | 'city' | 'country'>;
  approval?: Approval | null;
}

export interface Approval {
  id: string;
  workspace_id: string;
  message_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'draft';
  notes: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FollowUp {
  id: string;
  workspace_id: string;
  lead_id: string;
  message_id: string | null;
  due_date: string;
  channel: MessageChannel;
  draft_subject: string;
  draft_body: string;
  status: FollowUpStatus;
  notes: string;
  completed_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  lead?: Pick<Lead, 'id' | 'business_name' | 'status' | 'opted_out'>;
}

export interface CustomerResponse {
  id: string;
  workspace_id: string;
  lead_id: string;
  message_id: string | null;
  response_type: ResponseType;
  content: string;
  suggested_reply: string;
  received_at: string;
  created_by: string | null;
  created_at: string;
  lead?: Pick<Lead, 'id' | 'business_name' | 'status'>;
}

export interface AppNotification {
  id: string;
  workspace_id: string;
  user_id: string | null;
  type: 'new_lead' | 'pending_approval' | 'follow_up_due' | 'customer_response' | 'converted' | 'system_error' | 'info';
  title: string;
  body: string;
  entity_type: string;
  entity_id: string | null;
  read_at: string | null;
  created_at: string;
}

export interface Integration {
  id: string;
  workspace_id: string;
  provider: string;
  status: 'not_configured' | 'configured' | 'connected' | 'error';
  config: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface AutomationSettings {
  id: string;
  workspace_id: string;
  ai_enabled: boolean;
  follow_up_days: number;
  notify_followups: boolean;
  daily_ai_limit: number;
  max_leads_per_campaign: number | null;
  max_outreach_attempts: number;
  min_qualification_score: number;
  allowed_channels: string[];
  working_hours_start: string;
  working_hours_end: string;
  pause_on_opt_out: boolean;
  require_approval_before_send: boolean;
  created_at: string;
  updated_at: string;
}

export interface AiUsageLog {
  id: string;
  workspace_id: string;
  user_id: string;
  task: string;
  model: string;
  status: string;
  prompt_tokens: number;
  completion_tokens: number;
  latency_ms: number;
  error: string;
  created_at: string;
}

// ---------- Generated content shapes ----------
export interface OfferContent {
  title: string;
  introduction: string;
  problem: string;
  solution: string;
  benefits: string[];
  price_display: string;
  call_to_action: string;
}

export interface MessageContent {
  subject: string;
  body: string;
}
