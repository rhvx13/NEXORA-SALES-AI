import { describe, expect, it } from 'vitest';
import {
  ruleBasedAnalysis,
  ruleBasedFollowUp,
  ruleBasedMessage,
  ruleBasedOffer,
  ruleBasedReply,
} from '../src/lib/templates';

const lead = {
  business_name: 'Le Petit Bistro',
  category: 'Restaurant',
  city: 'Lyon',
  country: 'France',
  website: 'https://lepetitbistro.fr',
  email: 'contact@lepetitbistro.fr',
  phone: null,
  instagram_url: null,
  facebook_url: null,
  notes: 'Public page shows a paper menu.',
  verification_status: 'partial' as const,
};

const service = { name: 'Digital restaurant menus with QR codes', description: 'Mobile menus with QR codes.' };

describe('rule-based analysis', () => {
  it('lists only observed signals and missing fields honestly', () => {
    const result = ruleBasedAnalysis(lead, service);
    expect(result.method).toBe('rules');
    expect(result.observed_signals.join(' ')).toContain('https://lepetitbistro.fr');
    expect(result.observed_signals.join(' ')).not.toContain('phone');
    expect(result.missing_information).toContain('Phone or WhatsApp number');
    expect(result.missing_information).not.toContain('Public website');
    expect(result.estimated_quality).toBeGreaterThan(0);
    expect(result.reasoning).toContain('Rule-based');
  });

  it('does not invent emails, phones or websites for an empty lead', () => {
    const result = ruleBasedAnalysis({ business_name: 'Unknown Biz' }, service);
    const text = JSON.stringify(result);
    expect(result.observed_signals).toEqual([]);
    expect(text).not.toMatch(/@/);
    expect(text).not.toMatch(/https?:\/\//);
    expect(result.missing_information).toContain('Public website');
  });
});

describe('rule-based offers', () => {
  it('uses exactly the price and currency entered by the user', () => {
    const offer = ruleBasedOffer({
      lead,
      serviceName: service.name,
      serviceDescription: service.description,
      price: 390,
      currency: 'EUR',
      language: 'en',
      tone: 'professional',
      customerNeeds: '',
    });
    expect(offer.price_display).toContain('390');
    expect(offer.price_display).toContain('EUR');
    expect(offer.title).toContain('Le Petit Bistro');
    expect(offer.benefits.length).toBeGreaterThan(0);
  });

  it('never adds discounts, guarantees, testimonials or a different price', () => {
    const offer = ruleBasedOffer({
      lead,
      serviceName: service.name,
      serviceDescription: service.description,
      price: 250,
      currency: 'EUR',
      language: 'en',
      tone: 'friendly',
      customerNeeds: 'More direct orders',
    });
    const text = JSON.stringify(offer).toLowerCase();
    expect(text).not.toContain('discount');
    expect(text).not.toContain('guarantee');
    expect(text).not.toContain('testimonial');
    expect(text).not.toContain('free');
    expect(text).not.toContain('2500');
  });

  it('supports French and Arabic output', () => {
    const fr = ruleBasedOffer({ lead, serviceName: service.name, serviceDescription: '', price: 300, currency: 'EUR', language: 'fr', tone: 'formal', customerNeeds: '' });
    expect(fr.title).toContain('pour');
    expect(fr.price_display).toContain('300 EUR');
    const ar = ruleBasedOffer({ lead, serviceName: service.name, serviceDescription: '', price: 300, currency: 'EUR', language: 'ar', tone: 'professional', customerNeeds: '' });
    expect(ar.title).toContain('لـ');
    expect(ar.price_display).toContain('300 EUR');
  });
});

describe('rule-based messages', () => {
  it('leaves the subject empty for non-email channels', () => {
    for (const channel of ['whatsapp', 'instagram', 'facebook'] as const) {
      const msg = ruleBasedMessage({ lead, serviceName: service.name, channel, language: 'en', tone: 'friendly' });
      expect(msg.subject).toBe('');
      expect(msg.body).toContain('Le Petit Bistro');
      expect(msg.body.length).toBeLessThanOrEqual(1500);
    }
  });

  it('creates an email subject and body in all supported languages', () => {
    const en = ruleBasedMessage({ lead, serviceName: service.name, channel: 'email', language: 'en', tone: 'professional' });
    expect(en.subject).toContain('Le Petit Bistro');
    expect(en.body).toContain('Le Petit Bistro');
    const fr = ruleBasedMessage({ lead, serviceName: service.name, channel: 'email', language: 'fr', tone: 'formal' });
    expect(fr.subject).toContain('Le Petit Bistro');
    expect(fr.body).toMatch(/Bonjour/);
    const ar = ruleBasedMessage({ lead, serviceName: service.name, channel: 'whatsapp', language: 'ar', tone: 'direct' });
    expect(ar.body).toMatch(/[\u0600-\u06FF]/);
  });

  it('mentions only public fields; no fabricated contact details', () => {
    const msg = ruleBasedMessage({ lead, serviceName: service.name, channel: 'email', language: 'en', tone: 'professional' });
    expect(msg.body).not.toMatch(/\+33/);
    expect(msg.body).not.toContain('instagram.com');
    expect(msg.body.toLowerCase()).not.toContain('guaranteed');
  });

  it('drafts follow-ups and suggested replies for each response type', () => {
    const fu = ruleBasedFollowUp({ lead, serviceName: service.name, channel: 'email', language: 'en', tone: 'professional' });
    expect(fu.subject).toContain('Follow-up');
    expect(fu.body).toContain('Le Petit Bistro');
    const negative = ruleBasedReply({ lead, responseType: 'negative', serviceName: service.name, language: 'en', tone: 'professional' });
    expect(negative.toLowerCase()).toContain('will not follow up');
    const meeting = ruleBasedReply({ lead, responseType: 'meeting_request', serviceName: service.name, language: 'fr', tone: 'professional' });
    expect(meeting).toContain('échange');
  });
});
