import type { Language, MessageChannel, Tone } from './types';

export function cleanText(value: unknown, max = 2000): string {
  if (value === null || value === undefined) return '';
  return String(value).replaceAll('\u0000', '').trim().slice(0, max);
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) && value.length <= 254;
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  return isValidHttpUrl(text) ? text : null;
}

export function normalizeUrl(value: unknown): string | null {
  const text = cleanText(value, 500);
  if (!text) return null;
  if (/^[a-z][a-z0-9+-]*:/i.test(text) && !/^https?:\/\//i.test(text)) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  if (!isValidHttpUrl(withScheme)) return null;
  try {
    return new URL(withScheme).toString();
  } catch {
    return null;
  }
}

export function normalizePhone(value: unknown): string | null {
  const text = cleanText(value, 40);
  if (!text) return null;
  return text;
}

export interface LeadFormInput {
  business_name: string;
  category: string;
  country: string;
  city: string;
  target_type: string;
  website: string;
  email: string;
  phone: string;
  whatsapp: string;
  instagram_url: string;
  facebook_url: string;
  source_url: string;
  verification_status: 'unverified' | 'partial' | 'verified';
  notes: string;
}

export type LeadValidation = { ok: true; value: LeadFormInput } | { ok: false; errors: Record<string, string> };

export function validateLeadInput(raw: Record<string, unknown>): LeadValidation {
  const errors: Record<string, string> = {};
  const business_name = cleanText(raw.business_name, 200);
  if (!business_name) errors.business_name = 'Business name is required.';
  if (business_name.length > 200) errors.business_name = 'Business name is too long.';

  const email = cleanText(raw.email, 254);
  if (email && !isValidEmail(email)) errors.email = 'Enter a valid public email address.';

  const websiteRaw = cleanText(raw.website, 500);
  const website = normalizeUrl(websiteRaw);
  if (websiteRaw && !website) errors.website = 'Enter a valid website URL.';

  const instaRaw = cleanText(raw.instagram_url, 500);
  const instagram_url = normalizeUrl(instaRaw);
  if (instaRaw && !instagram_url) errors.instagram_url = 'Enter a valid Instagram URL.';

  const fbRaw = cleanText(raw.facebook_url, 500);
  const facebook_url = normalizeUrl(fbRaw);
  if (fbRaw && !facebook_url) errors.facebook_url = 'Enter a valid Facebook URL.';

  const srcRaw = cleanText(raw.source_url, 500);
  const source_url = normalizeUrl(srcRaw);
  if (srcRaw && !source_url) errors.source_url = 'Enter a valid source URL.';

  const verification_status =
    raw.verification_status === 'verified' || raw.verification_status === 'partial' ? raw.verification_status : 'unverified';

  const value: LeadFormInput = {
    business_name,
    category: cleanText(raw.category, 100),
    country: cleanText(raw.country, 100),
    city: cleanText(raw.city, 100),
    target_type: cleanText(raw.target_type, 120),
    website: website ?? '',
    email,
    phone: cleanText(raw.phone, 60),
    whatsapp: cleanText(raw.whatsapp, 60),
    instagram_url: instagram_url ?? '',
    facebook_url: facebook_url ?? '',
    source_url: source_url ?? '',
    verification_status,
    notes: cleanText(raw.notes, 4000),
  };

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value };
}

export function validateSignup(email: string, password: string, fullName: string, company: string): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!isValidEmail(email.trim())) errors.email = 'Enter a valid email address.';
  if (password.length < 8) errors.password = 'Use at least 8 characters.';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) errors.password = 'Use letters and numbers.';
  if (fullName.trim().length > 100) errors.fullName = 'Name is too long.';
  if (company.trim().length > 120) errors.company = 'Company name is too long.';
  return errors;
}

export function validateOfferInput(input: {
  price: string;
  title?: string;
  serviceName?: string;
  language?: string;
  tone?: string;
}): Record<string, string> {
  const errors: Record<string, string> = {};
  const price = Number(input.price);
  if (input.price === '' || !Number.isFinite(price)) errors.price = 'Enter the price you want to show.';
  else if (price <= 0) errors.price = 'Price must be greater than zero.';
  else if (price > 10_000_000) errors.price = 'Price is too large.';
  if (!cleanText(input.serviceName, 160)) errors.serviceName = 'Choose or enter the service you offer.';
  if (input.language && !['en', 'fr', 'ar'].includes(input.language)) errors.language = 'Unsupported language.';
  if (input.tone && !['professional', 'friendly', 'direct', 'formal'].includes(input.tone)) errors.tone = 'Unsupported tone.';
  return errors;
}

export function validateMessageInput(input: {
  body: string;
  channel: string;
  language?: string;
  tone?: string;
}): Record<string, string> {
  const errors: Record<string, string> = {};
  const body = cleanText(input.body, 8000);
  if (!body) errors.body = 'Message text is required.';
  if (body.length > 8000) errors.body = 'Message is too long (8000 characters maximum).';
  if (!['email', 'whatsapp', 'instagram', 'facebook'].includes(input.channel)) errors.channel = 'Unsupported channel.';
  if (input.channel !== 'email' && body.length > 1500) errors.body = 'Keep direct messages under 1500 characters.';
  if (input.language && !['en', 'fr', 'ar'].includes(input.language)) errors.language = 'Unsupported language.';
  if (input.tone && !['professional', 'friendly', 'direct', 'formal'].includes(input.tone)) errors.tone = 'Unsupported tone.';
  return errors;
}

const CURRENCY_ALIASES: Record<string, string> = {
  '€': 'EUR',
  EURO: 'EUR',
  EUROS: 'EUR',
  $: 'USD',
  DOLLAR: 'USD',
  DOLLARS: 'USD',
  '£': 'GBP',
  DH: 'MAD',
  DHS: 'MAD',
  DIRHAM: 'MAD',
  DIRHAMS: 'MAD',
  'درهم': 'MAD',
  'د.م.': 'MAD',
  'د.م': 'MAD',
};

export function currencyError(value: unknown): string {
  const raw = cleanText(value, 20);
  if (!raw) return '';
  const upper = raw.toUpperCase();
  if (CURRENCY_ALIASES[upper] || CURRENCY_ALIASES[raw]) return '';
  if (/^[A-Z]{3}$/.test(upper)) return '';
  return 'Enter a 3-letter currency code such as EUR, USD or MAD.';
}

export function normalizeCurrency(value: unknown, fallback = 'EUR'): string {
  const raw = cleanText(value, 20);
  if (!raw) return fallback;
  const upper = raw.toUpperCase();
  const alias = CURRENCY_ALIASES[upper] ?? CURRENCY_ALIASES[raw];
  if (alias) return alias;
  return /^[A-Z]{3}$/.test(upper) ? upper : fallback;
}

export function normalizeLanguage(value: unknown): Language {
  return value === 'fr' || value === 'ar' ? value : 'en';
}

export function normalizeTone(value: unknown): Tone {
  return value === 'friendly' || value === 'direct' || value === 'formal' ? value : 'professional';
}

export function normalizeChannel(value: unknown): MessageChannel {
  return value === 'whatsapp' || value === 'instagram' || value === 'facebook' ? value : 'email';
}

export function errorMessage(error: unknown): string {
  if (!error) return 'Unknown error.';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (typeof error === 'object') {
    const e = error as { message?: string; details?: string; hint?: string; error_description?: string };
    return e.message || e.details || e.error_description || e.hint || 'Request failed.';
  }
  return 'Request failed.';
}
