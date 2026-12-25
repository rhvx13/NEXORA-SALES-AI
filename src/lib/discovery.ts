// Public OpenStreetMap lead discovery.
// Runs in the user's browser against free, CORS-enabled public services:
//  - Photon (Komoot) geocoder, with Nominatim and Open-Meteo as fallbacks
//  - Overpass API mirrors for real business records
// It never invents businesses, emails, phone numbers, websites or social profiles.

export interface DiscoveryCandidate {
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
  source_url: string;
  discovery_date: string;
  verification_status: 'unverified';
  notes: string;
  quality_score: number;
  status: 'new';
}

export interface DiscoveryResult {
  leads: DiscoveryCandidate[];
  geocoded: string;
  total_found: number;
  skipped_no_name: number;
  source: string;
}

export interface DiscoveryInput {
  city: string;
  country: string;
  category: string;
  targetType: string;
  keywords: string;
}

export interface GeoResult {
  display_name?: string;
  boundingbox?: string[];
  address?: Record<string, string>;
}

export interface OsmElement {
  type: string;
  id: number;
  tags?: Record<string, string>;
}

const MAX_RESULTS = 60;

export const OVERPASS_ENDPOINTS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

export const CATEGORY_QUERIES: Record<string, string[]> = {
  all: [
    '["amenity"~"^(restaurant|cafe|fast_food|bar|pub|ice_cream|bank|clinic|dentist|doctors|pharmacy|school|language_school|kindergarten|hospital|美容|car_repair|car_wash|fuel|post_office|place_of_worship|community_centre|gym|spa|hotel|hostel|travel_agent)$"]',
    '["shop"]',
    '["office"]',
    '["craft"]',
    '["tourism"~"^(hotel|guest_house|hostel|attraction|museum|gallery|information)$"]',
    '["leisure"~"^(fitness_centre|sports_centre|beauty|spa|park)$"]',
  ],
  restaurant: ['["amenity"="restaurant"]'],
  cafe: ['["amenity"="cafe"]'],
  fast_food: ['["amenity"="fast_food"]'],
  bakery: ['["shop"="bakery"]'],
  bar: ['["amenity"="bar"]'],
  ice_cream: ['["amenity"="ice_cream"]'],
  food: ['["amenity"="restaurant"]', '["amenity"="cafe"]', '["amenity"="fast_food"]', '["shop"="bakery"]', '["amenity"="ice_cream"]'],
};

function cleanText(value: unknown, max = 500): string {
  if (value === null || value === undefined) return '';
  return String(value).replaceAll('\u0000', '').trim().slice(0, max);
}

function safeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeUrl(value: unknown): string | null {
  const text = cleanText(value, 500);
  if (!text) return null;
  if (/^[a-z][a-z0-9+-]*:/i.test(text) && !/^https?:\/\//i.test(text)) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString().slice(0, 500);
  } catch {
    return null;
  }
}

function osmCategory(tags: Record<string, string>): string {
  const amenity = tags.amenity ?? '';
  const shop = tags.shop ?? '';
  if (amenity === 'restaurant') return 'Restaurant';
  if (amenity === 'cafe') return 'Cafe';
  if (amenity === 'fast_food') return 'Fast food';
  if (amenity === 'bar' || amenity === 'pub') return 'Bar';
  if (amenity === 'ice_cream') return 'Ice cream';
  if (shop === 'bakery') return 'Bakery';
  if (shop === 'pastry') return 'Pastry shop';
  if (shop === 'coffee') return 'Coffee shop';
  if (shop === 'confectionery') return 'Confectionery';
  if (amenity) return amenity.replace(/_/g, ' ');
  if (shop) return shop.replace(/_/g, ' ');
  if (tags.office) return `${tags.office.replace(/_/g, ' ')} office`;
  if (tags.craft) return `${tags.craft.replace(/_/g, ' ')} service`;
  if (tags.tourism) return tags.tourism.replace(/_/g, ' ');
  if (tags.leisure) return tags.leisure.replace(/_/g, ' ');
  return 'Local business';
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function photonToGeo(payload: unknown, fallbackCity: string, fallbackCountry: string): GeoResult | null {
  const features = (payload as { features?: { properties?: Record<string, unknown> }[] } | null)?.features;
  if (!Array.isArray(features)) return null;
  for (const feature of features) {
    const props = feature?.properties;
    const extent = props?.extent;
    if (!props || !Array.isArray(extent) || extent.length !== 4) continue;
    const [west, north, east, south] = extent.map(Number);
    if (![west, north, east, south].every(Number.isFinite)) continue;
    const name = cleanText(props.name, 120);
    const city = cleanText(props.city ?? props.town ?? props.village ?? props.name ?? fallbackCity, 120);
    const state = cleanText(props.state, 120);
    const country = cleanText(props.country ?? fallbackCountry, 120);
    return {
      display_name: [name, city, state, country].filter(Boolean).join(', '),
      boundingbox: [String(south), String(north), String(west), String(east)],
      address: { city, country },
    };
  }
  return null;
}

export function openMeteoToGeo(payload: unknown, fallbackCity: string, fallbackCountry: string): GeoResult | null {
  const results = (payload as { results?: Record<string, unknown>[] } | null)?.results;
  if (!Array.isArray(results) || results.length === 0) return null;
  const wanted = fallbackCountry.trim().toLowerCase();
  const pick =
    results.find((r) => !wanted || cleanText(r.country, 120).toLowerCase().includes(wanted) || cleanText(r.country_code, 10).toLowerCase() === wanted) ??
    (wanted ? undefined : results[0]);
  if (!pick) return null;
  const lat = Number(pick.latitude);
  const lon = Number(pick.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const south = lat - 0.07;
  const north = lat + 0.07;
  const west = lon - 0.1;
  const east = lon + 0.1;
  const name = cleanText(pick.name ?? fallbackCity, 120);
  const country = cleanText(pick.country ?? fallbackCountry, 120);
  const admin = cleanText(pick.admin1, 120);
  return {
    display_name: [name, admin, country].filter(Boolean).join(', '),
    boundingbox: [String(south), String(north), String(west), String(east)],
    address: { city: name, country },
  };
}

async function geocodeWithPhoton(q: string, city: string, country: string): Promise<GeoResult | null> {
  try {
    const url = `https://photon.komoot.io/api/?${new URLSearchParams({ q, limit: '5', lang: 'en' }).toString()}`;
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 12000);
    if (!res.ok) return null;
    return photonToGeo(await res.json(), city, country);
  } catch {
    return null;
  }
}

async function geocodeWithNominatim(q: string): Promise<GeoResult | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({
      q,
      format: 'json',
      limit: '1',
      addressdetails: '1',
    }).toString()}`;
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json', 'Accept-Language': 'en' } }, 12000);
    if (!res.ok) return null;
    const data = (await res.json()) as GeoResult[];
    if (Array.isArray(data) && data.length > 0 && data[0].boundingbox?.length === 4) return data[0];
  } catch {
    // try next geocoder
  }
  return null;
}

async function geocodeWithOpenMeteo(city: string, country: string): Promise<GeoResult | null> {
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({
      name: city,
      count: '5',
      language: 'en',
      format: 'json',
    }).toString()}`;
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 12000);
    if (!res.ok) return null;
    return openMeteoToGeo(await res.json(), city, country);
  } catch {
    return null;
  }
}

export async function geocodeCity(city: string, country: string): Promise<GeoResult | null> {
  const queries = country ? [`${city}, ${country}`, city] : [city];
  for (const q of queries) {
    const photon = await geocodeWithPhoton(q, city, country);
    if (photon) return photon;
    const nominatim = await geocodeWithNominatim(q);
    if (nominatim) return nominatim;
  }
  return geocodeWithOpenMeteo(city, country);
}

async function fetchOverpass(query: string): Promise<OsmElement[] | null> {
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: `data=${encodeURIComponent(query)}`,
        },
        25000,
      );
      if (!res.ok) continue;
      const data = (await res.json()) as { elements?: OsmElement[] };
      if (Array.isArray(data.elements)) return data.elements;
    } catch {
      // try the next mirror
    }
  }
  return null;
}

export function buildOverpassQuery(geo: GeoResult, category: string, keywords: string, city: string, country: string): string | null {
  const bboxParts = (geo.boundingbox ?? []).slice(0, 4).map(Number);
  if (bboxParts.length !== 4 || !bboxParts.every(Number.isFinite)) return null;
  const [south, north, west, east] = bboxParts;
  const bbox = `${south},${west},${north},${east}`;
  let filters = CATEGORY_QUERIES[category];
  if (!filters) {
    const keyword = keywords.split(',')[0]?.trim() ?? '';
    if (!keyword) return null;
    filters = [`["name"~"${safeRegex(keyword)}",i]`];
  }
  const parts = filters.map((f) => `nwr${f}(${bbox});`).join('\n');
  void city;
  void country;
  return `[out:json][timeout:25];\n(\n${parts}\n);\nout center tags 80;`;
}

export function mapOsmElements(
  elements: OsmElement[],
  geo: GeoResult,
  input: Pick<DiscoveryInput, 'city' | 'country' | 'category' | 'targetType' | 'keywords'>,
): { leads: DiscoveryCandidate[]; skippedNoName: number } {
  const keywordList = input.keywords
    .toLowerCase()
    .split(/[,;]+/)
    .map((k) => k.trim())
    .filter(Boolean);
  const address = geo.address ?? {};
  const resolvedCity = address.city || address.town || address.village || address.municipality || address.county || input.city;
  const resolvedCountry = address.country || input.country;
  let skippedNoName = 0;
  const leads: DiscoveryCandidate[] = [];
  const seen = new Set<string>();

  for (const el of elements) {
    const tags = el.tags ?? {};
    const name = cleanText(tags.name || tags['name:en'] || tags.brand, 200);
    if (!name) {
      skippedNoName += 1;
      continue;
    }
    if (keywordList.length > 0) {
      const haystack = `${name} ${tags.cuisine ?? ''} ${tags.description ?? ''} ${osmCategory(tags)}`.toLowerCase();
      if (!keywordList.some((k) => haystack.includes(k))) continue;
    }
    const key = `${name.toLowerCase()}|${resolvedCity.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const website = normalizeUrl(tags.website || tags['contact:website'] || tags.url);
    let instagram = normalizeUrl(tags['contact:instagram'] || tags.instagram);
    let facebook = normalizeUrl(tags['contact:facebook'] || tags.facebook);
    if (!instagram && website && /instagram\.com/i.test(website)) instagram = website;
    if (!facebook && website && /facebook\.com/i.test(website)) facebook = website;
    const email = cleanText(tags.email || tags['contact:email'], 254).toLowerCase();
    const phone = cleanText(tags.phone || tags['contact:phone'] || tags['contact:mobile'], 60);
    const whatsapp = cleanText(tags['contact:whatsapp'] || tags.whatsapp, 60);

    const addressParts = [
      [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' '),
      tags['addr:postcode'],
      tags['addr:city'] || resolvedCity,
    ].filter(Boolean);
    const noteParts: string[] = [];
    if (addressParts.length > 0) noteParts.push(`Address: ${addressParts.join(', ')}`);
    if (tags.cuisine) noteParts.push(`Cuisine: ${tags.cuisine}`);
    if (tags.opening_hours) noteParts.push(`Opening hours: ${tags.opening_hours}`);
    if (tags['addr:district']) noteParts.push(`District: ${tags['addr:district']}`);

    leads.push({
      business_name: name,
      category: cleanText(tags.amenity || tags.shop || tags.office || tags.craft || tags.tourism || tags.leisure || input.category || 'Local business', 100),
      country: resolvedCountry,
      city: resolvedCity,
      target_type: input.targetType,
      website,
      email: email || null,
      phone: phone || null,
      whatsapp: whatsapp || null,
      instagram_url: instagram,
      facebook_url: facebook,
      source_url: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      discovery_date: new Date().toISOString().slice(0, 10),
      verification_status: 'unverified',
      notes: noteParts.join(' | ').slice(0, 1000),
      quality_score: 0,
      status: 'new',
    });
    if (leads.length >= MAX_RESULTS) break;
  }

  return { leads, skippedNoName };
}

export async function discoverPublicLeads(input: DiscoveryInput): Promise<DiscoveryResult> {
  const city = cleanText(input.city, 100);
  const country = cleanText(input.country, 100);
  const category = cleanText(input.category, 40).toLowerCase();
  const targetType = cleanText(input.targetType, 120);
  const keywords = cleanText(input.keywords, 140);
  if (city.length < 2) throw new Error('Enter a city to search public map data.');
  if (category === 'other' && !keywords) {
    throw new Error('Choose a listed business category, or add a keyword to search by business name.');
  }

  const geo = await geocodeCity(city, country);
  if (!geo?.boundingbox) {
    throw new Error(
      `Could not locate "${city}${country ? `, ${country}` : ''}" with the free public geocoding services. Check the spelling or try a larger city.`,
    );
  }
  const query = buildOverpassQuery(geo, category, keywords, city, country);
  if (!query) throw new Error('Add a keyword when using the "Other" category.');

  const elements = await fetchOverpass(query);
  if (!elements) {
    throw new Error('The public map data service is temporarily unavailable. Try again in a minute, or add leads manually.');
  }

  const mapped = mapOsmElements(elements, geo, { city, country, category, targetType, keywords });
  return {
    leads: mapped.leads,
    geocoded: geo.display_name || `${city}, ${country}`,
    total_found: elements.length,
    skipped_no_name: mapped.skippedNoName,
    source: 'OpenStreetMap',
  };
}
