import { describe, expect, it } from 'vitest';
import { csvToObjects, leadsToCsv, parseCsv } from '../src/lib/csv';
import type { Lead } from '../src/lib/types';

describe('CSV import and export', () => {
  it('parses quoted fields, escaped quotes and commas', () => {
    const rows = parseCsv('business_name,city,notes\n"Bistro, Le",Lyon,"Said ""hello""\nLine two"');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual(['Bistro, Le', 'Lyon', 'Said "hello"\nLine two']);
  });

  it('supports semicolon separators and header aliases', () => {
    const rows = csvToObjects('name;city;email\nCafe A;Paris;cafe@example.fr');
    expect(rows).toHaveLength(1);
    expect(rows[0].raw.business_name).toBe('Cafe A');
    expect(rows[0].raw.city).toBe('Paris');
    expect(rows[0].raw.email).toBe('cafe@example.fr');
  });

  it('handles a BOM and skips empty lines', () => {
    const rows = parseCsv('\uFEFFbusiness_name,city\n\nCafe B,Nice\n');
    expect(rows).toHaveLength(2);
    expect(rows[0][0]).toBe('business_name');
  });

  it('exports leads with proper escaping and no extra columns', () => {
    const lead = {
      business_name: 'Bistro, "Le"',
      category: 'Restaurant',
      country: 'France',
      city: 'Lyon',
      target_type: '',
      website: null,
      email: 'a@b.fr',
      phone: null,
      whatsapp: null,
      instagram_url: null,
      facebook_url: null,
      source_url: null,
      discovery_date: '2026-12-21',
      verification_status: 'verified',
      quality_score: 80,
      status: 'new',
      notes: 'line1\nline2',
    } as unknown as Lead;
    const csv = leadsToCsv([lead]);
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('business_name');
    expect(lines[1]).toContain('"Bistro, ""Le"""');
    expect(lines[1]).toContain('"line1\nline2"');
    const roundTrip = csvToObjects(csv);
    expect(roundTrip[0].raw.business_name).toBe('Bistro, "Le"');
    expect(roundTrip[0].raw.quality_score).toBe('80');
  });

  it('neutralizes spreadsheet formulas in exported cells', () => {
    const lead = {
      business_name: '=1+1',
      category: '+SUM(1,2)',
      country: '-2+3',
      city: '@SUM(A1)',
      target_type: '',
      website: null,
      email: null,
      phone: '+33612345678',
      whatsapp: null,
      instagram_url: null,
      facebook_url: null,
      source_url: null,
      discovery_date: '2026-12-21',
      verification_status: 'unverified',
      quality_score: 10,
      status: 'new',
      notes: 'safe',
    } as unknown as Lead;
    const csv = leadsToCsv([lead]);
    const dataLine = csv.split('\r\n')[1];
    expect(dataLine.startsWith("'=1+1")).toBe(true);
    expect(dataLine).toContain("'" + '+SUM(1,2)');
    expect(dataLine).toContain("'-2+3");
    expect(dataLine).toContain("'@SUM(A1)");
    expect(dataLine).toContain("'+33612345678");
  });

  it('returns nothing for a text without data rows', () => {
    expect(csvToObjects('business_name,city')).toEqual([]);
    expect(csvToObjects('')).toEqual([]);
  });
});
