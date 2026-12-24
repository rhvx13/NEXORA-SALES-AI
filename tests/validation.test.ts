import { describe, expect, it } from 'vitest';
import {
  cleanText,
  currencyError,
  isValidEmail,
  isValidHttpUrl,
  normalizeChannel,
  normalizeCurrency,
  normalizeLanguage,
  normalizeTone,
  normalizeUrl,
  validateLeadInput,
  validateMessageInput,
  validateOfferInput,
  validateSignup,
} from '../src/lib/validation';

describe('input validation', () => {
  it('validates emails', () => {
    expect(isValidEmail('owner@bistro.fr')).toBe(true);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('a@b')).toBe(false);
    expect(isValidEmail('')).toBe(false);
  });

  it('normalizes and validates URLs safely', () => {
    expect(normalizeUrl('bistro.fr')).toBe('https://bistro.fr/');
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUrl('ftp://example.com')).toBeNull();
    expect(isValidHttpUrl('https://example.com/path')).toBe(true);
    expect(isValidHttpUrl('data:text/html,<script>')).toBe(false);
  });

  it('strips null bytes and trims text', () => {
    expect(cleanText('  hello\u0000world  ')).toBe('helloworld');
    expect(cleanText(undefined)).toBe('');
    expect(cleanText('abcdef', 3)).toBe('abc');
  });

  it('rejects a lead without a business name and reports field errors', () => {
    const result = validateLeadInput({ business_name: '  ', email: 'bad', website: 'javascript:alert(1)' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.business_name).toBeTruthy();
      expect(result.errors.email).toBeTruthy();
      expect(result.errors.website).toBeTruthy();
    }
  });

  it('accepts and normalizes a valid lead', () => {
    const result = validateLeadInput({
      business_name: ' Le Bistrot ',
      category: ' Restaurant ',
      city: 'Lyon',
      country: 'France',
      email: 'hello@bistrot.fr',
      website: 'bistrot.fr',
      verification_status: 'verified',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.business_name).toBe('Le Bistrot');
      expect(result.value.website).toBe('https://bistrot.fr/');
      expect(result.value.verification_status).toBe('verified');
    }
  });

  it('validates signup fields', () => {
    expect(validateSignup('owner@bistro.fr', 'StrongPass123', 'Owner', 'Bistro')).toEqual({});
    expect(validateSignup('bad', 'short', '', '').email).toBeTruthy();
    expect(validateSignup('owner@bistro.fr', 'short', '', '').password).toBeTruthy();
  });

  it('requires a positive, finite offer price', () => {
    expect(validateOfferInput({ price: '', serviceName: 'QR menu' }).price).toBeTruthy();
    expect(validateOfferInput({ price: '0', serviceName: 'QR menu' }).price).toBeTruthy();
    expect(validateOfferInput({ price: '-10', serviceName: 'QR menu' }).price).toBeTruthy();
    expect(validateOfferInput({ price: 'abc', serviceName: 'QR menu' }).price).toBeTruthy();
    expect(validateOfferInput({ price: '390', serviceName: 'QR menu' })).toEqual({});
  });

  it('validates message input per channel', () => {
    expect(validateMessageInput({ body: '', channel: 'email' }).body).toBeTruthy();
    expect(validateMessageInput({ body: 'Hello', channel: 'sms' }).channel).toBeTruthy();
    expect(validateMessageInput({ body: 'x'.repeat(1600), channel: 'whatsapp' }).body).toBeTruthy();
    expect(validateMessageInput({ body: 'Hello there', channel: 'whatsapp' })).toEqual({});
  });

  it('normalizes currency codes and rejects short codes', () => {
    expect(normalizeCurrency('eur')).toBe('EUR');
    expect(normalizeCurrency(' DH ')).toBe('MAD');
    expect(normalizeCurrency('درهم')).toBe('MAD');
    expect(normalizeCurrency('€')).toBe('EUR');
    expect(normalizeCurrency('')).toBe('EUR');
    expect(normalizeCurrency('US')).toBe('EUR');
    expect(currencyError('EUR')).toBe('');
    expect(currencyError('DH')).toBe('');
    expect(currencyError('')).toBe('');
    expect(currencyError('US')).toBeTruthy();
    expect(currencyError('د.م.')).toBe('');
  });

  it('normalizes enum-like settings to safe defaults', () => {
    expect(normalizeLanguage('fr')).toBe('fr');
    expect(normalizeLanguage('xx')).toBe('en');
    expect(normalizeTone('formal')).toBe('formal');
    expect(normalizeTone('weird')).toBe('professional');
    expect(normalizeChannel('whatsapp')).toBe('whatsapp');
    expect(normalizeChannel('fax')).toBe('email');
  });
});
