import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  buildOverpassQuery,
  discoverPublicLeads,
  mapOsmElements,
  openMeteoToGeo,
  photonToGeo,
  type GeoResult,
} from '../src/lib/discovery';

const lyonGeo: GeoResult = {
  display_name: 'Lyon, Auvergne-Rhône-Alpes, France',
  boundingbox: ['45.7073666', '45.8082628', '4.7718132', '4.8984161'],
  address: { city: 'Lyon', country: 'France' },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('photonToGeo', () => {
  it('converts a Photon feature into a bounding box', () => {
    const geo = photonToGeo(
      {
        features: [
          {
            properties: {
              name: 'Lyon',
              city: 'Lyon',
              state: 'Auvergne-Rhône-Alpes',
              country: 'France',
              extent: [4.7718132, 45.8082628, 4.8984161, 45.7073666],
            },
          },
        ],
      },
      'Lyon',
      'France',
    );
    expect(geo?.boundingbox).toEqual(['45.7073666', '45.8082628', '4.7718132', '4.8984161']);
    expect(geo?.address).toEqual({ city: 'Lyon', country: 'France' });
  });

  it('skips features without a valid extent', () => {
    expect(photonToGeo({ features: [{ properties: { name: 'Lyon' } }] }, 'Lyon', 'France')).toBeNull();
  });
});

describe('openMeteoToGeo', () => {
  it('builds a bounding box around the matched city', () => {
    const geo = openMeteoToGeo(
      { results: [{ name: 'Lyon', latitude: 45.75, longitude: 4.85, country: 'France' }] },
      'Lyon',
      'France',
    );
    expect(geo?.boundingbox).toHaveLength(4);
    expect(Number(geo?.boundingbox?.[0])).toBeLessThan(45.75);
    expect(Number(geo?.boundingbox?.[1])).toBeGreaterThan(45.75);
  });
});

describe('buildOverpassQuery', () => {
  it('uses a bounding box and the chosen category filter', () => {
    const q = buildOverpassQuery(lyonGeo, 'cafe', '', 'Lyon', 'France');
    expect(q).toContain('nwr["amenity"="cafe"](45.7073666,4.7718132,45.8082628,4.8984161);');
    expect(q).toContain('out center tags 80;');
  });

  it('uses the keyword for the Other category and rejects empty keywords', () => {
    expect(buildOverpassQuery(lyonGeo, 'other', 'pizza, bistro', 'Lyon', 'France')).toContain('["name"~"pizza",i]');
    expect(buildOverpassQuery(lyonGeo, 'other', '', 'Lyon', 'France')).toBeNull();
  });

  it('returns null without a valid bounding box', () => {
    expect(buildOverpassQuery({}, 'cafe', '', 'Lyon', 'France')).toBeNull();
  });
});

describe('mapOsmElements', () => {
  it('maps real records, keeps missing contacts empty and deduplicates by name and city', () => {
    const result = mapOsmElements(
      [
        {
          type: 'node',
          id: 101,
          tags: {
            name: 'Cafe Lumiere',
            amenity: 'cafe',
            website: 'cafelumiere.fr',
            phone: '+33 4 00 00 00 01',
            'addr:housenumber': '12',
            'addr:street': 'Rue de la Republique',
            cuisine: 'coffee_shop',
          },
        },
        {
          type: 'node',
          id: 102,
          tags: { name: 'cafe lumiere', amenity: 'cafe' },
        },
        {
          type: 'way',
          id: 103,
          tags: { amenity: 'cafe' },
        },
        {
          type: 'node',
          id: 104,
          tags: { name: 'Bistro Social', amenity: 'restaurant', website: 'https://instagram.com/bistrosocial' },
        },
      ],
      lyonGeo,
      { city: 'Lyon', country: 'France', category: 'food', targetType: 'Restaurants', keywords: '' },
    );
    expect(result.leads).toHaveLength(2);
    expect(result.skippedNoName).toBe(1);
    const [first, second] = result.leads;
    expect(first.business_name).toBe('Cafe Lumiere');
    expect(first.website).toBe('https://cafelumiere.fr/');
    expect(first.email).toBeNull();
    expect(first.whatsapp).toBeNull();
    expect(first.instagram_url).toBeNull();
    expect(first.facebook_url).toBeNull();
    expect(first.source_url).toBe('https://www.openstreetmap.org/node/101');
    expect(first.verification_status).toBe('unverified');
    expect(first.notes).toContain('Address: 12 Rue de la Republique, Lyon');
    expect(second.instagram_url).toBe('https://instagram.com/bistrosocial');
    expect(second.phone).toBeNull();
  });

  it('filters by keywords when given', () => {
    const result = mapOsmElements(
      [
        { type: 'node', id: 1, tags: { name: 'Pizza Roma', amenity: 'restaurant', cuisine: 'pizza' } },
        { type: 'node', id: 2, tags: { name: 'Cafe Lumiere', amenity: 'cafe' } },
      ],
      lyonGeo,
      { city: 'Lyon', country: 'France', category: 'food', targetType: 'Restaurants', keywords: 'pizza' },
    );
    expect(result.leads.map((l) => l.business_name)).toEqual(['Pizza Roma']);
  });
});

describe('discoverPublicLeads', () => {
  it('geocodes and fetches public records using the browser fetch API', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes('photon.komoot.io')) {
        return new Response(
          JSON.stringify({
            features: [
              {
                properties: {
                  name: 'Lyon',
                  city: 'Lyon',
                  country: 'France',
                  extent: [4.7718, 45.8082, 4.8984, 45.7073],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.includes('/api/interpreter')) {
        return new Response(
          JSON.stringify({
            elements: [{ type: 'node', id: 55, tags: { name: 'Cafe Test', amenity: 'cafe', phone: '+33 1 23 45 67 89' } }],
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await discoverPublicLeads({
      city: 'Lyon',
      country: 'France',
      category: 'cafe',
      targetType: 'Cafes',
      keywords: '',
    });
    expect(result.source).toBe('OpenStreetMap');
    expect(result.geocoded).toContain('Lyon');
    expect(result.leads).toHaveLength(1);
    expect(result.leads[0].source_url).toBe('https://www.openstreetmap.org/node/55');
    expect(fetchMock).toHaveBeenCalled();
  });

  it('reports a clear error when geocoding fails everywhere', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('blocked', { status: 403 })),
    );
    await expect(
      discoverPublicLeads({ city: 'Nowhereville', country: 'France', category: 'cafe', targetType: 'Cafes', keywords: '' }),
    ).rejects.toThrow(/Could not locate/);
  });
});
