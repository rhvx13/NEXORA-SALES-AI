import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus,
  Search,
  Trash2,
  Pencil,
  Upload,
  Download,
  MapPin,
  Globe,
  Mail,
  Phone,
  AlertTriangle,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { errorMessage, validateLeadInput } from '../lib/validation';
import { scoreLead } from '../lib/scoring';
import { csvToObjects, downloadTextFile, leadsToCsv } from '../lib/csv';
import { formatDate } from '../lib/format';
import {
  LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  LEAD_STATUS_TONE,
  type Lead,
  type LeadStatus,
} from '../lib/types';
import { logAudit, pushNotification } from '../lib/audit';
import { Badge, EmptyState, Field, Modal, Notice, PageHeader, ScorePill, Spinner } from '../components/ui';

const EMPTY_FORM = {
  business_name: '',
  category: '',
  country: '',
  city: '',
  target_type: '',
  website: '',
  email: '',
  phone: '',
  whatsapp: '',
  instagram_url: '',
  facebook_url: '',
  source_url: '',
  verification_status: 'unverified' as 'unverified' | 'partial' | 'verified',
  notes: '',
};

type LeadFormState = typeof EMPTY_FORM;
type SortKey = 'newest' | 'score' | 'name' | 'city';

export default function Leads() {
  const { workspace, services } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [cityFilter, setCityFilter] = useState('all');
  const [countryFilter, setCountryFilter] = useState('all');
  const [minScore, setMinScore] = useState(0);
  const [sortKey, setSortKey] = useState<SortKey>('newest');

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Lead | null>(null);
  const [form, setForm] = useState<LeadFormState>(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Lead | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState('');

  const primaryService = services[0] ?? null;

  const loadLeads = useCallback(async () => {
    if (!workspace) return;
    setError('');
    const { data, error: err } = await supabase
      .from('leads')
      .select('*')
      .eq('workspace_id', workspace.id)
      .order('created_at', { ascending: false });
    if (err) setError(errorMessage(err));
    setLeads((data as unknown as Lead[]) ?? []);
    setLoading(false);
  }, [workspace]);

  useEffect(() => {
    void loadLeads();
  }, [loadLeads]);

  function openCreate() {
    setEditing(null);
    setForm({ ...EMPTY_FORM, target_type: 'Restaurants, cafes and small food businesses' });
    setFormErrors({});
    setFormOpen(true);
  }

  function openEdit(lead: Lead) {
    setEditing(lead);
    setForm({
      business_name: lead.business_name,
      category: lead.category,
      country: lead.country,
      city: lead.city,
      target_type: lead.target_type,
      website: lead.website ?? '',
      email: lead.email ?? '',
      phone: lead.phone ?? '',
      whatsapp: lead.whatsapp ?? '',
      instagram_url: lead.instagram_url ?? '',
      facebook_url: lead.facebook_url ?? '',
      source_url: lead.source_url ?? '',
      verification_status: lead.verification_status,
      notes: lead.notes,
    });
    setFormErrors({});
    setFormOpen(true);
  }

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      openCreate();
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  useEffect(() => {
    const editId = searchParams.get('edit');
    if (editId && !loading) {
      const target = leads.find((l) => l.id === editId);
      if (target) {
        openEdit(target);
        const next = new URLSearchParams(searchParams);
        next.delete('edit');
        setSearchParams(next, { replace: true });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, leads, loading]);

  const categories = useMemo(() => Array.from(new Set(leads.map((l) => l.category).filter(Boolean))).sort(), [leads]);
  const cities = useMemo(() => Array.from(new Set(leads.map((l) => l.city).filter(Boolean))).sort(), [leads]);
  const countries = useMemo(() => Array.from(new Set(leads.map((l) => l.country).filter(Boolean))).sort(), [leads]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = leads.filter((l) => {
      if (statusFilter !== 'all' && l.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && l.category !== categoryFilter) return false;
      if (cityFilter !== 'all' && l.city !== cityFilter) return false;
      if (countryFilter !== 'all' && l.country !== countryFilter) return false;
      if (l.quality_score < minScore) return false;
      if (q) {
        const hay = `${l.business_name} ${l.category} ${l.city} ${l.country} ${l.email ?? ''} ${l.website ?? ''} ${l.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortKey === 'score') return b.quality_score - a.quality_score;
      if (sortKey === 'name') return a.business_name.localeCompare(b.business_name);
      if (sortKey === 'city') return a.city.localeCompare(b.city);
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }, [leads, search, statusFilter, categoryFilter, cityFilter, countryFilter, minScore, sortKey]);

  const submitForm = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    const validation = validateLeadInput(form);
    if (!validation.ok) {
      setFormErrors(validation.errors);
      return;
    }
    const v = validation.value;
    const score = scoreLead({ ...v, verification_status: v.verification_status }, primaryService).score;
    setSaving(true);
    try {
      if (editing) {
        const { error: err } = await supabase
          .from('leads')
          .update({
            ...v,
            website: v.website || null,
            email: v.email || null,
            phone: v.phone || null,
            whatsapp: v.whatsapp || null,
            instagram_url: v.instagram_url || null,
            facebook_url: v.facebook_url || null,
            source_url: v.source_url || null,
            quality_score: score,
          })
          .eq('id', editing.id)
          .eq('workspace_id', workspace.id);
        if (err) {
          if (err.code === '23505') throw new Error('Another lead already has the same business name, city and country.');
          throw err;
        }
        await logAudit(workspace.id, 'lead.updated', 'lead', editing.id, { business_name: v.business_name });
        toast('Lead updated.');
      } else {
        const { data, error: err } = await supabase
          .from('leads')
          .insert({
            workspace_id: workspace.id,
            ...v,
            website: v.website || null,
            email: v.email || null,
            phone: v.phone || null,
            whatsapp: v.whatsapp || null,
            instagram_url: v.instagram_url || null,
            facebook_url: v.facebook_url || null,
            source_url: v.source_url || null,
            quality_score: score,
            status: 'new',
          })
          .select('id')
          .single();
        if (err) {
          if (err.code === '23505') throw new Error('A lead with the same business name, city and country already exists.');
          throw err;
        }
        await logAudit(workspace.id, 'lead.created', 'lead', (data as { id: string }).id, { business_name: v.business_name });
        await pushNotification(workspace.id, 'new_lead', 'New lead added', `${v.business_name} was added to your pipeline.`, 'lead', (data as { id: string }).id);
        toast('Lead added.');
      }
      setFormOpen(false);
      await loadLeads();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || !workspace) return;
    setDeleting(true);
    try {
      const { error: err } = await supabase.from('leads').delete().eq('id', deleteTarget.id).eq('workspace_id', workspace.id);
      if (err) throw err;
      await logAudit(workspace.id, 'lead.deleted', 'lead', deleteTarget.id, { business_name: deleteTarget.business_name });
      toast('Lead deleted.');
      setDeleteTarget(null);
      await loadLeads();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleImport = async () => {
    if (!workspace) return;
    setImportResult('');
    if (importText.length > 1_000_000) {
      setImportResult('Import failed: CSV is too large (1 MB maximum). Split the file into smaller parts.');
      return;
    }
    const rows = csvToObjects(importText);
    if (rows.length === 0) {
      setImportResult('No data rows found. Add a header row and at least one lead.');
      return;
    }
    if (rows.length > 1000) {
      setImportResult('Import at most 1000 rows at a time.');
      return;
    }
    setImporting(true);
    try {
      const valid: Record<string, unknown>[] = [];
      const invalidLines: number[] = [];
      const seen = new Set<string>();
      for (const row of rows) {
        const validation = validateLeadInput(row.raw);
        if (!validation.ok) {
          invalidLines.push(row.rowNumber);
          continue;
        }
        const v = validation.value;
        const dedupe = `${v.business_name.toLowerCase()}|${v.city.toLowerCase()}|${v.country.toLowerCase()}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        const statusRaw = (row.raw.status ?? '').toLowerCase();
        const status = (LEAD_STATUSES as string[]).includes(statusRaw) ? (statusRaw as LeadStatus) : 'new';
        const score = scoreLead(v, primaryService).score;
        valid.push({
          workspace_id: workspace.id,
          ...v,
          website: v.website || null,
          email: v.email || null,
          phone: v.phone || null,
          whatsapp: v.whatsapp || null,
          instagram_url: v.instagram_url || null,
          facebook_url: v.facebook_url || null,
          source_url: v.source_url || null,
          quality_score: score,
          status,
        });
      }
      let inserted = 0;
      for (let i = 0; i < valid.length; i += 100) {
        const chunk = valid.slice(i, i + 100);
        const { data, error: err } = await supabase
          .from('leads')
          .upsert(chunk, { onConflict: 'workspace_id,dedupe_key', ignoreDuplicates: true })
          .select('id');
        if (err) throw err;
        inserted += (data as { id: string }[] | null)?.length ?? 0;
      }
      await logAudit(workspace.id, 'lead.imported', 'lead', null, { rows: rows.length, inserted });
      setImportResult(
        `Imported ${inserted} new lead${inserted === 1 ? '' : 's'}. Skipped ${valid.length - inserted} duplicate${valid.length - inserted === 1 ? '' : 's'}. ${invalidLines.length > 0 ? `Invalid rows: ${invalidLines.slice(0, 12).join(', ')}${invalidLines.length > 12 ? '…' : ''}.` : ''}`,
      );
      await loadLeads();
    } catch (err) {
      setImportResult(`Import failed: ${errorMessage(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const exportCsv = () => {
    if (filtered.length === 0) {
      toast('There are no leads to export.', 'info');
      return;
    }
    downloadTextFile(`ruvantir-leads-${new Date().toISOString().slice(0, 10)}.csv`, leadsToCsv(filtered));
    toast(`Exported ${filtered.length} lead${filtered.length === 1 ? '' : 's'}.`);
  };

  const previewScore = useMemo(
    () => scoreLead({ ...form, business_name: form.business_name || 'x' }, primaryService),
    [form, primaryService],
  );

  return (
    <div className="page">
      <PageHeader
        title="Leads CRM"
        subtitle="Organize prospects, prevent duplicates and move each lead through the pipeline."
        actions={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setImportOpen(true)}>
              <Upload size={16} /> Import CSV
            </button>
            <button type="button" className="btn btn-ghost" onClick={exportCsv}>
              <Download size={16} /> Export CSV
            </button>
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} /> Add lead
            </button>
          </>
        }
      />

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <section className="card filter-card">
        <div className="search-row">
          <Search size={17} />
          <input type="search" placeholder="Search business, city, email, notes…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search leads" />
        </div>
        <div className="filter-grid">
          <label>
            <span>Status</span>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All statuses</option>
              {LEAD_STATUSES.map((s) => <option key={s} value={s}>{LEAD_STATUS_LABELS[s]}</option>)}
            </select>
          </label>
          <label>
            <span>Category</span>
            <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="all">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label>
            <span>City</span>
            <select value={cityFilter} onChange={(e) => setCityFilter(e.target.value)}>
              <option value="all">All cities</option>
              {cities.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label>
            <span>Country</span>
            <select value={countryFilter} onChange={(e) => setCountryFilter(e.target.value)}>
              <option value="all">All countries</option>
              {countries.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label>
            <span>Min score: {minScore}</span>
            <input type="range" min={0} max={100} step={10} value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} />
          </label>
          <label>
            <span>Sort by</span>
            <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
              <option value="newest">Newest first</option>
              <option value="score">Score (high to low)</option>
              <option value="name">Business name</option>
              <option value="city">City</option>
            </select>
          </label>
        </div>
        <div className="filter-summary">
          <span className="muted small">Showing {filtered.length} of {leads.length} leads</span>
          <button
            type="button"
            className="btn btn-link"
            onClick={() => {
              setSearch('');
              setStatusFilter('all');
              setCategoryFilter('all');
              setCityFilter('all');
              setCountryFilter('all');
              setMinScore(0);
              setSortKey('newest');
            }}
          >
            Clear filters
          </button>
        </div>
      </section>

      {loading ? (
        <Spinner label="Loading leads…" />
      ) : leads.length === 0 ? (
        <EmptyState
          icon={<Users size={22} />}
          title="No leads yet"
          body="Use Lead Discovery to find local businesses from public map data, import a CSV, or add a lead manually."
          action={
            <>
              <Link to="/discovery" className="btn btn-secondary"><MapPin size={16} /> Open Lead Discovery</Link>
              <button type="button" className="btn btn-primary" onClick={openCreate}><Plus size={16} /> Add lead</button>
            </>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState icon={<Search size={22} />} title="No leads match your filters" body="Adjust the search or clear the filters." />
      ) : (
        <section className="card table-card">
          <div className="table-wrap">
            <table className="data-table leads-table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Category</th>
                  <th>Location</th>
                  <th>Contact</th>
                  <th>Score</th>
                  <th>Status</th>
                  <th className="th-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((lead) => (
                  <tr key={lead.id}>
                    <td data-label="Business">
                      <Link to={`/leads/${lead.id}`} className="lead-name">{lead.business_name}</Link>
                      <div className="muted small">Added {formatDate(lead.created_at)}</div>
                    </td>
                    <td data-label="Category">{lead.category || <span className="muted">—</span>}</td>
                    <td data-label="Location">{[lead.city, lead.country].filter(Boolean).join(', ') || <span className="muted">—</span>}</td>
                    <td data-label="Contact">
                      <div className="contact-icons">
                        {lead.website ? <Globe size={14} aria-label="Website available" /> : null}
                        {lead.email ? <Mail size={14} aria-label="Email available" /> : null}
                        {lead.phone || lead.whatsapp ? <Phone size={14} aria-label="Phone available" /> : null}
                        {!lead.website && !lead.email && !lead.phone && !lead.whatsapp ? <span className="muted small">None</span> : null}
                      </div>
                    </td>
                    <td data-label="Score"><ScorePill score={lead.quality_score} size="sm" /></td>
                    <td data-label="Status"><Badge tone={LEAD_STATUS_TONE[lead.status]}>{LEAD_STATUS_LABELS[lead.status]}</Badge></td>
                    <td data-label="Actions" className="td-actions">
                      <button type="button" className="icon-btn" aria-label={`View ${lead.business_name}`} title="Open profile" onClick={() => navigate(`/leads/${lead.id}`)}><Search size={16} /></button>
                      <button type="button" className="icon-btn" aria-label={`Edit ${lead.business_name}`} title="Edit lead" onClick={() => openEdit(lead)}><Pencil size={16} /></button>
                      <button type="button" className="icon-btn icon-btn-danger" aria-label={`Delete ${lead.business_name}`} title="Delete lead" onClick={() => setDeleteTarget(lead)}><Trash2 size={16} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <Modal
        open={formOpen}
        title={editing ? 'Edit lead' : 'Add a lead manually'}
        onClose={() => setFormOpen(false)}
        wide
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setFormOpen(false)}>Cancel</button>
            <button type="submit" form="lead-form" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Add lead'}</button>
          </>
        }
      >
        <form id="lead-form" onSubmit={submitForm} noValidate>
          <div className="form-grid">
            <Field label="Business name *" htmlFor="lead-name" error={formErrors.business_name} className="span-2">
              <input id="lead-name" type="text" value={form.business_name} onChange={(e) => setForm({ ...form, business_name: e.target.value })} placeholder="e.g. Le Petit Bistro" />
            </Field>
            <Field label="Category" htmlFor="lead-category">
              <input id="lead-category" type="text" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="Restaurant, Cafe…" />
            </Field>
            <Field label="Target customer type" htmlFor="lead-target">
              <input id="lead-target" type="text" value={form.target_type} onChange={(e) => setForm({ ...form, target_type: e.target.value })} placeholder="Restaurants and cafes" />
            </Field>
            <Field label="City" htmlFor="lead-city">
              <input id="lead-city" type="text" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </Field>
            <Field label="Country" htmlFor="lead-country">
              <input id="lead-country" type="text" value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} />
            </Field>
            <Field label="Public website" htmlFor="lead-website" error={formErrors.website}>
              <input id="lead-website" type="url" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} placeholder="https://…" />
            </Field>
            <Field label="Public email" htmlFor="lead-email" error={formErrors.email}>
              <input id="lead-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="contact@…" />
            </Field>
            <Field label="Public phone" htmlFor="lead-phone">
              <input id="lead-phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </Field>
            <Field label="WhatsApp (public)" htmlFor="lead-whatsapp">
              <input id="lead-whatsapp" type="tel" value={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.value })} />
            </Field>
            <Field label="Instagram URL" htmlFor="lead-insta" error={formErrors.instagram_url}>
              <input id="lead-insta" type="url" value={form.instagram_url} onChange={(e) => setForm({ ...form, instagram_url: e.target.value })} />
            </Field>
            <Field label="Facebook URL" htmlFor="lead-fb" error={formErrors.facebook_url}>
              <input id="lead-fb" type="url" value={form.facebook_url} onChange={(e) => setForm({ ...form, facebook_url: e.target.value })} />
            </Field>
            <Field label="Source URL" htmlFor="lead-source" error={formErrors.source_url} hint="Where you found this business (public page).">
              <input id="lead-source" type="url" value={form.source_url} onChange={(e) => setForm({ ...form, source_url: e.target.value })} />
            </Field>
            <Field label="Verification status" htmlFor="lead-verification">
              <select id="lead-verification" value={form.verification_status} onChange={(e) => setForm({ ...form, verification_status: e.target.value as LeadFormState['verification_status'] })}>
                <option value="unverified">Unverified</option>
                <option value="partial">Partially verified</option>
                <option value="verified">Verified against public source</option>
              </select>
            </Field>
            <Field label="Notes" htmlFor="lead-notes" className="span-2" hint="Only record facts you checked. Leave fields empty when information is unavailable.">
              <textarea id="lead-notes" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </Field>
          </div>
          <div className="score-preview">
            <ScorePill score={previewScore.score} />
            <span className="muted small">
              Transparent score: {previewScore.factors.filter((f) => f.points > 0).map((f) => `${f.label} +${f.points}`).join(' · ') || 'no positive signals yet'}
            </span>
          </div>
        </form>
      </Modal>

      <Modal
        open={importOpen}
        title="Import leads from CSV"
        onClose={() => setImportOpen(false)}
        wide
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setImportOpen(false)}>Close</button>
            <button type="button" className="btn btn-primary" onClick={() => void handleImport()} disabled={importing || !importText.trim()}>{importing ? 'Importing…' : 'Import leads'}</button>
          </>
        }
      >
        <Notice tone="info">
          Header row required. Supported columns: business_name, category, country, city, target_type, website, email, phone, whatsapp, instagram_url, facebook_url, source_url, verification_status, status, notes. Duplicate leads (same name, city and country) are skipped. Imported rows keep the verification status you provide.
        </Notice>
        <Field label="Paste CSV content" htmlFor="csv-text" hint="Comma or semicolon separated. Quoted fields are supported.">
          <textarea id="csv-text" rows={8} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={'business_name,category,country,city,website,email,phone\nLe Petit Bistro,Restaurant,France,Paris,https://example.com,contact@example.com,+33...'} />
        </Field>
        <div className="row gap">
          <input
            type="file"
            accept=".csv,text/csv,text/plain"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file) {
                if (file.size > 1_000_000) {
                  setImportResult('Import failed: CSV is too large (1 MB maximum). Split the file into smaller parts.');
                  e.target.value = '';
                  return;
                }
                setImportResult('');
                setImportText(await file.text());
              }
            }}
          />
        </div>
        {importResult ? <Notice tone={importResult.startsWith('Import failed') || importResult.startsWith('No data') ? 'danger' : 'success'}>{importResult}</Notice> : null}
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title="Delete this lead?"
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button type="button" className="btn btn-danger" onClick={() => void confirmDelete()} disabled={deleting}>{deleting ? 'Deleting…' : 'Delete lead'}</button>
          </>
        }
      >
        <div className="confirm-body">
          <AlertTriangle size={22} />
          <p>
            <strong>{deleteTarget?.business_name}</strong> and all linked notes, offers, messages, follow-ups and responses will be permanently deleted. This action cannot be undone.
          </p>
        </div>
      </Modal>
    </div>
  );
}
