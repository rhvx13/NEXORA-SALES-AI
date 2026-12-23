import { describe, expect, it } from 'vitest';
import { scoreLead } from '../src/lib/scoring';

const service = {
  name: 'Digital restaurant menus with QR codes',
  description: 'Mobile menus for restaurants and cafes.',
};

const fullLead = {
  business_name: 'Le Petit Bistro',
  category: 'Restaurant',
  country: 'France',
  city: 'Lyon',
  website: 'https://lepetitbistro.example',
  email: 'contact@lepetitbistro.example',
  phone: '+33 4 00 00 00 00',
  instagram_url: 'https://instagram.com/lepetitbistro',
  source_url: 'https://www.openstreetmap.org/node/123',
  verification_status: 'verified' as const,
  notes: 'Has a paper menu and a public website.',
};

describe('transparent lead scoring', () => {
  it('gives 100 points when all transparent criteria are met', () => {
    const result = scoreLead(fullLead, service);
    expect(result.score).toBe(100);
    expect(result.band).toBe('high');
    expect(result.factors.reduce((s, f) => s + f.max, 0)).toBe(100);
  });

  it('does not reward missing information and reports each factor', () => {
    const result = scoreLead(
      { business_name: 'No Contact Cafe', category: 'Restaurant', city: 'Lyon', verification_status: 'unverified' },
      service,
    );
    expect(result.score).toBe(20); // category fit 15 + location 5
    expect(result.band).toBe('low');
    expect(result.factors.find((f) => f.label === 'Public email')?.points).toBe(0);
    expect(result.factors.find((f) => f.label === 'Public website')?.detail).toContain('No public website');
  });

  it('is deterministic and bounded between 0 and 100', () => {
    const a = scoreLead(fullLead, service).score;
    const b = scoreLead(fullLead, service).score;
    expect(a).toBe(b);
    const empty = scoreLead({}, service);
    expect(empty.score).toBeGreaterThanOrEqual(0);
    expect(empty.score).toBeLessThanOrEqual(100);
  });

  it('classifies medium fit between 40 and 69', () => {
    const result = scoreLead(
      {
        business_name: 'Cafe Test',
        category: 'Restaurant',
        city: 'Lyon',
        website: 'https://cafe.example',
        email: 'hello@cafe.example',
        verification_status: 'unverified',
      },
      service,
    );
    expect(result.score).toBe(60);
    expect(result.band).toBe('medium');
  });

  it('keeps a partly verified source above an unverified one', () => {
    const base = { business_name: 'X', website: 'https://x.example' };
    const partial = scoreLead({ ...base, source_url: 'https://example.org/x', verification_status: 'partial' }, service);
    const unverified = scoreLead({ ...base, verification_status: 'unverified' }, service);
    expect(partial.score).toBeGreaterThan(unverified.score);
  });
});

import { QUALIFICATION_MIN_SCORE, passesQualification } from '../src/lib/scoring';

describe('qualification threshold', () => {
  it('passes at or above the default threshold', () => {
    expect(passesQualification(QUALIFICATION_MIN_SCORE)).toBe(true);
    expect(passesQualification(100)).toBe(true);
  });

  it('fails below the default threshold', () => {
    expect(passesQualification(QUALIFICATION_MIN_SCORE - 1)).toBe(false);
  });

  it('honours a custom threshold', () => {
    expect(passesQualification(30, 30)).toBe(true);
    expect(passesQualification(29, 30)).toBe(false);
  });
});
