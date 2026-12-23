import type { Lead } from './types';

export interface LeadInput {
  business_name?: string | null;
  category?: string | null;
  country?: string | null;
  city?: string | null;
  target_type?: string | null;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  instagram_url?: string | null;
  facebook_url?: string | null;
  source_url?: string | null;
  verification_status?: Lead['verification_status'] | null;
  notes?: string | null;
}

export interface ScoreFactor {
  label: string;
  points: number;
  max: number;
  detail: string;
}

export interface ScoreResult {
  score: number;
  band: 'high' | 'medium' | 'low';
  factors: ScoreFactor[];
}

function present(v: string | null | undefined): boolean {
  return Boolean(v && v.trim().length > 0);
}

/**
 * Transparent, deterministic lead score. No certainty is implied: the score only
 * reflects which public information fields are present and how well the category
 * fits the service being offered. Maximum 100 points.
 */
export function scoreLead(lead: LeadInput, service?: { name?: string | null; description?: string | null } | null): ScoreResult {
  const factors: ScoreFactor[] = [];

  factors.push({
    label: 'Public website',
    points: present(lead.website) ? 20 : 0,
    max: 20,
    detail: present(lead.website) ? 'A public website is listed.' : 'No public website is listed.',
  });
  factors.push({
    label: 'Public email',
    points: present(lead.email) ? 20 : 0,
    max: 20,
    detail: present(lead.email) ? 'A public email address is listed.' : 'No public email is listed.',
  });
  factors.push({
    label: 'Phone contact',
    points: present(lead.phone) || present(lead.whatsapp) ? 15 : 0,
    max: 15,
    detail: present(lead.phone) || present(lead.whatsapp) ? 'A public phone or WhatsApp number is listed.' : 'No phone number is listed.',
  });
  factors.push({
    label: 'Social profile',
    points: present(lead.instagram_url) || present(lead.facebook_url) ? 10 : 0,
    max: 10,
    detail: present(lead.instagram_url) || present(lead.facebook_url) ? 'At least one public social profile is listed.' : 'No social profile is listed.',
  });

  const serviceText = `${service?.name ?? ''} ${service?.description ?? ''}`.toLowerCase();
  const category = (lead.category ?? '').toLowerCase();
  let categoryMatch = false;
  if (present(category)) {
    if (serviceText.includes(category)) categoryMatch = true;
    else {
      const words = category.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
      categoryMatch = words.some((w) => serviceText.includes(w));
    }
  }
  factors.push({
    label: 'Category fit',
    points: categoryMatch ? 15 : 0,
    max: 15,
    detail: categoryMatch
      ? `The category "${lead.category}" matches the offered service.`
      : present(category)
        ? `The category "${lead.category}" is not clearly linked to the service.`
        : 'No category is recorded.',
  });

  factors.push({
    label: 'Location known',
    points: present(lead.city) || present(lead.country) ? 5 : 0,
    max: 5,
    detail: present(lead.city) || present(lead.country) ? 'City or country is recorded.' : 'Location is missing.',
  });
  factors.push({
    label: 'Source verified',
    points: lead.verification_status === 'verified' ? 10 : present(lead.source_url) ? 5 : 0,
    max: 10,
    detail:
      lead.verification_status === 'verified'
        ? 'The record is linked to a verified public source.'
        : present(lead.source_url)
          ? 'A source URL is recorded, but verification is incomplete.'
          : 'No verified source is recorded.',
  });
  factors.push({
    label: 'Useful context',
    points: (lead.notes ?? '').trim().length >= 10 ? 5 : 0,
    max: 5,
    detail: (lead.notes ?? '').trim().length >= 10 ? 'Notes or public details are available.' : 'Little context is available yet.',
  });

  const raw = factors.reduce((sum, f) => sum + f.points, 0);
  const score = Math.max(0, Math.min(100, raw));
  const band: ScoreResult['band'] = score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low';
  return { score, band, factors };
}

export const QUALIFICATION_MIN_SCORE = 40;

/**
 * Decide whether a lead passes the workspace qualification threshold.
 * The threshold is a conservative default: a lead must reach it before the
 * user sees it as a qualified prospect.
 */
export function passesQualification(score: number, minScore: number = QUALIFICATION_MIN_SCORE): boolean {
  return score >= minScore;
}

export function scoreBandLabel(band: ScoreResult['band']): string {
  if (band === 'high') return 'High fit';
  if (band === 'medium') return 'Medium fit';
  return 'Low fit';
}
