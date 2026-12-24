import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MapPin, Radar, Search, Database, CheckCircle2, ChevronRight, Info } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { discoverPublicLeads, type DiscoveryResult } from '../lib/discovery';
import { errorMessage } from '../lib/validation';
import { scoreLead } from '../lib/scoring';
import { logAudit } from '../lib/audit';
import type { Lead } from '../lib/types';
import { Badge, EmptyState, Field, Notice, PageHeader, ScorePill, Spinner } from '../components/ui';

const DISCOVERY_LIMIT_PER_HOUR = 12;

const CATEGORY_OPTIONS = [
  { value: 'food', label: 'Food & drink businesses (restaurants, cafes, bakeries…)' },
  { value: 'restaurant', label: 'Restaurants' },
  { value: 'cafe', label: 'Cafes' },
  { value: 'fast_food', label: 'Fast food' },
  { value: 'bakery', label: 'Bakeries' },
  { value: 'bar', label: 'Bars' },
  { value: 'ice_cream', label: 'Ice cream shops' },
  { value: 'other', label: 'Other (search by keyword)' },
];

export default function Discovery() {
  const { workspace, services, campaigns } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [category, setCategory] = useState('food');
  const [country, setCountry] = useState('');
  const [city, setCity] = useState('');
  const [targetType, setTargetType] = useState('Restaurants, cafes and small food businesses');
  const [keywords, setKeywords] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<DiscoveryResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [recent, setRecent] = useState<Lead[]>([]);


  const primaryService = services[0] ?? null;

  const loadRecent = useCallback(async () => {
    if (!workspace) return;
    const { data } = await supabase
      .from('leads')
      .select('*')
      .eq('workspace_id', workspace.id)
      .order('created_at', { ascending: false })
      .limit(6);
    setRecent((data as unknown as Lead[]) ?? []);
  }, [workspace]);

  useEffect(() => {
    void loadRecent();
  }, [loadRecent]);

  useEffect(() => {
    if (campaigns.length > 0 && !campaignId) setCampaignId(campaigns[0].id);
  }, [campaigns, campaignId]);

  const runSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    setError('');
    setResult(null);
    setSaveMessage('');
    if (city.trim().length < 2) {
      setError('Enter a city to search public map data.');
      return;
    }
    if (country.trim().length < 2) {
      setError('Enter a country to narrow the search.');
      return;
    }
    if (category === 'other' && !keywords.trim()) {
      setError('Add a keyword when using the "Other" category.');
      return;
    }
    setLoading(true);
    const started = Date.now();
    let succeeded = false;
    let usageUserId: string | null = null;
    try {
      const hourAgo = new Date(Date.now() - 3600_000).toISOString();
      const [{ count }, userResult] = await Promise.all([
        supabase
          .from('ai_usage_logs')
          .select('id', { count: 'exact', head: true })
          .eq('workspace_id', workspace.id)
          .eq('task', 'discovery')
          .gte('created_at', hourAgo),
        supabase.auth.getUser(),
      ]);
      usageUserId = userResult.data.user?.id ?? null;
      if ((count ?? 0) >= DISCOVERY_LIMIT_PER_HOUR) {
        setError(`Discovery limit reached (${DISCOVERY_LIMIT_PER_HOUR} searches per hour on the free public data source). Try again later.`);
        return;
      }
      // Respect the campaign cap when a campaign is selected.
      if (campaignId) {
        const selected = campaigns.find((c) => c.id === campaignId);
        const cap = selected?.max_leads ?? null;
        if (cap !== null && cap !== undefined) {
          const { count: existing } = await supabase
            .from('leads')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', workspace.id)
            .eq('campaign_id', campaignId);
          if ((existing ?? 0) >= cap) {
            setError(`This campaign already has its cap of ${cap} prospects. Increase the cap or create another campaign.`);
            return;
          }
        }
      }
      // Every candidate comes from a real OpenStreetMap record. There is no
      // unverified or invented result path in this page.
      const data = await discoverPublicLeads({
        city: city.trim(),
        country: country.trim(),
        category,
        targetType: targetType.trim(),
        keywords: keywords.trim(),
      });
      succeeded = true;
      const scored = data.leads.map((lead) => ({
        ...lead,
        quality_score: scoreLead(lead, primaryService).score,
      }));
      const next: DiscoveryResult = { ...data, leads: scored };
      setResult(next);
      setSelected(new Set(scored.map((l) => l.source_url)));
      if (scored.length === 0) toast('No matching businesses found in this area. Try a larger city or fewer keywords.', 'info');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      if (usageUserId) {
        void supabase
          .from('ai_usage_logs')
          .insert({
            workspace_id: workspace.id,
            user_id: usageUserId,
            task: 'discovery',
            model: 'openstreetmap',
            status: succeeded ? 'success' : 'error',
            latency_ms: Date.now() - started,
            error: succeeded ? '' : 'discovery_failed',
          })
          .then(
            () => undefined,
            () => undefined,
          );
      }
      setLoading(false);
    }
  };

  const toggle = (url: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const allSelected = Boolean(result && result.leads.length > 0 && selected.size === result.leads.length);

  const saveSelected = async () => {
    if (!workspace || !result) return;
    const chosen = result.leads.filter((l) => selected.has(l.source_url));
    if (chosen.length === 0) {
      toast('Select at least one prospect to save.', 'info');
      return;
    }
    setSaving(true);
    setSaveMessage('');
    try {
      const { data: sourceRow } = await supabase
        .from('lead_sources')
        .select('id')
        .eq('workspace_id', workspace.id)
        .eq('name', 'OpenStreetMap')
        .maybeSingle();
      const sourceId = (sourceRow as { id: string } | null)?.id ?? null;
      const rows = chosen.map((c) => ({
        ...c,
        workspace_id: workspace.id,
        source_id: sourceId,
        campaign_id: campaignId || null,
        status: 'new',
      }));
      const { data: inserted, error: err } = await supabase
        .from('leads')
        .upsert(rows, { onConflict: 'workspace_id,dedupe_key', ignoreDuplicates: true })
        .select('id');
      if (err) throw err;
      const count = (inserted as { id: string }[] | null)?.length ?? 0;
      const skipped = chosen.length - count;
      await logAudit(workspace.id, 'lead.discovered', 'lead', null, { inserted: count, skipped, city, country, category });
      setSaveMessage(
        `Saved ${count} new lead${count === 1 ? '' : 's'}${skipped > 0 ? `. ${skipped} duplicate${skipped === 1 ? ' was' : 's were'} skipped.` : '.'}`,
      );
      setSelected(new Set());
      await loadRecent();
      if (count > 0) toast(`Saved ${count} lead${count === 1 ? '' : 's'}.`);
    } catch (err) {
      setSaveMessage(`Could not save: ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const selectedCount = useMemo(() => selected.size, [selected]);

  return (
    <div className="page">
      <PageHeader
        title="AI Lead Discovery"
        subtitle="Find local businesses from public OpenStreetMap data. Only real, sourced records are stored — nothing is invented."
      />

      <div className="grid-discovery">
        <section className="card">
          <div className="card-head">
            <h2>Search public business data</h2>
            <Badge tone="info">OpenStreetMap · no API key</Badge>
          </div>
          <form onSubmit={runSearch} className="form-grid" noValidate>
            <Field label="Business category *" htmlFor="disc-category" className="span-2">
              <select id="disc-category" value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORY_OPTIONS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="City *" htmlFor="disc-city">
              <input id="disc-city" type="text" value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g. Lyon" />
            </Field>
            <Field label="Country *" htmlFor="disc-country">
              <input id="disc-country" type="text" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="e.g. France" />
            </Field>
            <Field label="Target customer type" htmlFor="disc-target">
              <input id="disc-target" type="text" value={targetType} onChange={(e) => setTargetType(e.target.value)} />
            </Field>
            <Field label="Optional keywords" htmlFor="disc-keywords" hint="Comma separated; matches name, cuisine or description.">
              <input id="disc-keywords" type="text" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="e.g. pizza, bistro" />
            </Field>
            {campaigns.length > 0 ? (
              <Field label="Save to campaign" htmlFor="disc-campaign" className="span-2">
                <select id="disc-campaign" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                  {campaigns.map((c) => {
                    const cap = c.max_leads !== null && c.max_leads !== undefined ? ` (cap ${c.max_leads})` : '';
                    return (
                      <option key={c.id} value={c.id}>
                        {c.name}{cap}
                      </option>
                    );
                  })}
                </select>
              </Field>
            ) : null}
            <div className="span-2 row gap">
              <button type="submit" className="btn btn-primary" disabled={loading}>
                <Radar size={16} /> {loading ? 'Searching public data…' : 'Find prospects'}
              </button>
              {loading ? <Spinner label="This can take 10–30 seconds…" /> : null}
            </div>
          </form>

          <Notice tone="info">
            <strong>How discovery works.</strong> Your browser asks public OpenStreetMap services (Photon/Nominatim + Overpass) for real businesses in the area.
            Missing fields stay empty. We never guess emails, phone numbers, websites or social profiles. Search limits: 12 searches per hour per user on the free public data source.
          </Notice>

          {error ? <Notice tone="danger">{error}</Notice> : null}

          {result ? (
            <div className="discovery-results">
              <div className="results-head">
                <div>
                  <h3>{result.leads.length} prospect{result.leads.length === 1 ? '' : 's'} found</h3>
                  <p className="muted small">
                    Area: {result.geocoded} · {result.total_found} public records checked{result.skipped_no_name > 0 ? ` · ${result.skipped_no_name} without a name skipped` : ''} · Source: {result.source}
                  </p>
                </div>
                <div className="row gap">
                  <label className="check-label">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={(e) => setSelected(e.target.checked ? new Set(result.leads.map((l) => l.source_url)) : new Set())}
                    />
                    Select all
                  </label>
                  <button type="button" className="btn btn-primary" onClick={() => void saveSelected()} disabled={saving || selectedCount === 0}>
                    <Database size={16} /> {saving ? 'Saving…' : `Save ${selectedCount} selected`}
                  </button>
                </div>
              </div>

              {saveMessage ? <Notice tone={saveMessage.startsWith('Could not') ? 'danger' : 'success'}>{saveMessage}</Notice> : null}

              {result.leads.length === 0 ? (
                <EmptyState
                  icon={<MapPin size={22} />}
                  title="No businesses matched"
                  body="Try a larger city, a different category, or fewer keywords. You can also add a lead manually."
                  action={<Link to="/leads?new=1" className="btn btn-secondary">Add lead manually</Link>}
                />
              ) : (
                <div className="candidate-list">
                  {result.leads.map((lead) => {
                    const checked = selected.has(lead.source_url);
                    return (
                      <article key={lead.source_url} className={`candidate-card ${checked ? 'candidate-checked' : ''}`}>
                        <input type="checkbox" checked={checked} onChange={() => toggle(lead.source_url)} aria-label={`Select ${lead.business_name}`} />
                        <div className="candidate-main">
                          <div className="candidate-title">
                            <strong>{lead.business_name}</strong>
                            <Badge tone="neutral">{lead.category}</Badge>
                            <Badge tone="warning">Unverified</Badge>
                            <ScorePill score={lead.quality_score} size="sm" />
                          </div>
                          <p className="muted small">
                            {[lead.city, lead.country].filter(Boolean).join(', ')}
                            {lead.notes ? ` · ${lead.notes}` : ''}
                          </p>
                          <div className="candidate-links">
                            {lead.website ? <span>Website</span> : null}
                            {lead.email ? <span>Email</span> : null}
                            {lead.phone ? <span>Phone</span> : null}
                            {lead.whatsapp ? <span>WhatsApp</span> : null}
                            {lead.instagram_url ? <span>Instagram</span> : null}
                            {lead.facebook_url ? <span>Facebook</span> : null}
                            {!lead.website && !lead.email && !lead.phone && !lead.whatsapp && !lead.instagram_url && !lead.facebook_url ? <span className="muted">No public contact fields in the source</span> : null}
                          </div>
                          <a href={lead.source_url} target="_blank" rel="noreferrer noopener" className="source-link">
                            <CheckCircle2 size={13} /> Public map source: OpenStreetMap
                          </a>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : !loading ? (
            <EmptyState
              icon={<Search size={22} />}
              title="Start with a city"
              body="Example: category Food & drink, city Paris, country France. Results come from public map data with source links."
            />
          ) : null}
        </section>

        <aside className="stack">
          <section className="card">
            <div className="card-head">
              <h2>Limits and honesty</h2>
            </div>
            <ul className="info-list">
              <li><Info size={15} /> OpenStreetMap is free and open, but coverage and contact details vary by area.</li>
              <li><Info size={15} /> No scraping of restricted sites and no bypassing of access controls.</li>
              <li><Info size={15} /> Public map records can be outdated. Manually verify each business and its contact details before outreach.</li>
              <li><Info size={15} /> If public data is not available for your area, add leads manually or import a CSV you collected lawfully.</li>
            </ul>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Recently added leads</h2>
            </div>
            {recent.length === 0 ? (
              <p className="muted small">No leads yet.</p>
            ) : (
              <ul className="recent-list">
                {recent.map((lead) => (
                  <li key={lead.id}>
                    <button type="button" className="recent-item" onClick={() => navigate(`/leads/${lead.id}`)}>
                      <span>
                        <strong>{lead.business_name}</strong>
                        <small className="muted">{[lead.city, lead.country].filter(Boolean).join(', ')}</small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
