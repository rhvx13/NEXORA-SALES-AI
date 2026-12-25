import type { Lead } from './types';

/** Parse CSV text into rows of objects. Handles quoted fields and escaped quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const input = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === ';') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

const HEADER_ALIASES: Record<string, string> = {
  business_name: 'business_name',
  'business name': 'business_name',
  name: 'business_name',
  company: 'business_name',
  category: 'category',
  country: 'country',
  city: 'city',
  target_type: 'target_type',
  'target type': 'target_type',
  website: 'website',
  url: 'website',
  email: 'email',
  phone: 'phone',
  telephone: 'phone',
  whatsapp: 'whatsapp',
  instagram_url: 'instagram_url',
  instagram: 'instagram_url',
  facebook_url: 'facebook_url',
  facebook: 'facebook_url',
  source_url: 'source_url',
  source: 'source_url',
  verification_status: 'verification_status',
  status: 'status',
  notes: 'notes',
};

export interface CsvImportRow {
  rowNumber: number;
  raw: Record<string, string>;
}

export function csvToObjects(text: string): CsvImportRow[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => HEADER_ALIASES[h.trim().toLowerCase()] ?? h.trim().toLowerCase());
  const out: CsvImportRow[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const raw: Record<string, string> = {};
    headers.forEach((h, idx) => {
      raw[h] = (rows[i][idx] ?? '').trim();
    });
    out.push({ rowNumber: i + 1, raw });
  }
  return out;
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  // Neutralize spreadsheet formulas (CSV injection) when the export is opened in Excel/Sheets.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\n\r;]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export const LEAD_EXPORT_COLUMNS: (keyof Lead)[] = [
  'business_name',
  'category',
  'country',
  'city',
  'target_type',
  'website',
  'email',
  'phone',
  'whatsapp',
  'instagram_url',
  'facebook_url',
  'source_url',
  'discovery_date',
  'verification_status',
  'quality_score',
  'status',
  'notes',
];

export function leadsToCsv(leads: Lead[]): string {
  const header = LEAD_EXPORT_COLUMNS.join(',');
  const lines = leads.map((lead) =>
    LEAD_EXPORT_COLUMNS.map((col) => csvCell(lead[col])).join(','),
  );
  return [header, ...lines].join('\r\n');
}

export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
