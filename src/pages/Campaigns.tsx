import { useState, type FormEvent } from 'react';
import { Megaphone, Plus, Pencil, Trash2, Sparkles, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/validation';
import { logAudit } from '../lib/audit';
import { LANGUAGES, TONES, type Campaign, type Language, type Service, type Tone } from '../lib/types';
import { Badge, EmptyState, Field, Modal, Notice, PageHeader } from '../components/ui';

const EMPTY_SERVICE = { name: '', description: '', default_price: '', currency: 'EUR', language: 'en' as Language, tone: 'professional' as Tone };
const EMPTY_CAMPAIGN = { name: '', service_id: '', category: '', country: '', city: '', target_type: '', keywords: '', status: 'active' as Campaign['status'] };

export default function Campaigns() {
  const { workspace, services, campaigns, refreshWorkspace } = useAuth();
  const { toast } = useToast();

  const [serviceOpen, setServiceOpen] = useState(false);
  const [editingService, setEditingService] = useState<Service | null>(null);
  const [serviceForm, setServiceForm] = useState(EMPTY_SERVICE);
  const [savingService, setSavingService] = useState(false);

  const [campaignOpen, setCampaignOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<Campaign | null>(null);
  const [campaignForm, setCampaignForm] = useState(EMPTY_CAMPAIGN);
  const [savingCampaign, setSavingCampaign] = useState(false);
  const [error, setError] = useState('');

  const openServiceCreate = () => {
    setEditingService(null);
    setServiceForm(EMPTY_SERVICE);
    setError('');
    setServiceOpen(true);
  };
  const openServiceEdit = (s: Service) => {
    setEditingService(s);
    setServiceForm({
      name: s.name,
      description: s.description,
      default_price: s.default_price !== null ? String(s.default_price) : '',
      currency: s.currency,
      language: s.language,
      tone: s.tone,
    });
    setError('');
    setServiceOpen(true);
  };

  const saveService = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    if (!serviceForm.name.trim()) {
      setError('Service name is required.');
      return;
    }
    const price = serviceForm.default_price.trim() === '' ? null : Number(serviceForm.default_price);
    if (price !== null && (!Number.isFinite(price) || price < 0)) {
      setError('Default price must be a positive number or empty.');
      return;
    }
    setSavingService(true);
    setError('');
    try {
      const payload = {
        workspace_id: workspace.id,
        name: serviceForm.name.trim().slice(0, 160),
        description: serviceForm.description.trim().slice(0, 4000),
        default_price: price,
        currency: serviceForm.currency.trim().toUpperCase().slice(0, 3) || 'EUR',
        language: serviceForm.language,
        tone: serviceForm.tone,
      };
      if (editingService) {
        const { error: err } = await supabase.from('services').update(payload).eq('id', editingService.id).eq('workspace_id', workspace.id);
        if (err) throw err;
        await logAudit(workspace.id, 'service.updated', 'service', editingService.id, { name: payload.name });
      } else {
        const { data, error: err } = await supabase.from('services').insert(payload).select('id').single();
        if (err) throw err;
        await logAudit(workspace.id, 'service.created', 'service', (data as { id: string }).id, { name: payload.name });
      }
      toast(editingService ? 'Service updated.' : 'Service created.');
      setServiceOpen(false);
      await refreshWorkspace();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingService(false);
    }
  };

  const deleteService = async (s: Service) => {
    if (!workspace) return;
    if (!window.confirm(`Delete the service "${s.name}"? Campaigns and offers keep working but lose their link to this service.`)) return;
    try {
      const { error: err } = await supabase.from('services').delete().eq('id', s.id).eq('workspace_id', workspace.id);
      if (err) throw err;
      await logAudit(workspace.id, 'service.deleted', 'service', s.id, { name: s.name });
      toast('Service deleted.');
      await refreshWorkspace();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const openCampaignCreate = () => {
    setEditingCampaign(null);
    setCampaignForm({ ...EMPTY_CAMPAIGN, service_id: services[0]?.id ?? '' });
    setError('');
    setCampaignOpen(true);
  };
  const openCampaignEdit = (c: Campaign) => {
    setEditingCampaign(c);
    setCampaignForm({
      name: c.name,
      service_id: c.service_id ?? '',
      category: c.category,
      country: c.country,
      city: c.city,
      target_type: c.target_type,
      keywords: c.keywords,
      status: c.status,
    });
    setError('');
    setCampaignOpen(true);
  };

  const saveCampaign = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    if (!campaignForm.name.trim()) {
      setError('Campaign name is required.');
      return;
    }
    setSavingCampaign(true);
    setError('');
    try {
      const payload = {
        workspace_id: workspace.id,
        name: campaignForm.name.trim().slice(0, 160),
        service_id: campaignForm.service_id || null,
        category: campaignForm.category.trim().slice(0, 100),
        country: campaignForm.country.trim().slice(0, 100),
        city: campaignForm.city.trim().slice(0, 100),
        target_type: campaignForm.target_type.trim().slice(0, 120),
        keywords: campaignForm.keywords.trim().slice(0, 300),
        status: campaignForm.status,
      };
      if (editingCampaign) {
        const { error: err } = await supabase.from('campaigns').update(payload).eq('id', editingCampaign.id).eq('workspace_id', workspace.id);
        if (err) throw err;
        await logAudit(workspace.id, 'campaign.updated', 'campaign', editingCampaign.id, { name: payload.name });
      } else {
        const { data, error: err } = await supabase.from('campaigns').insert(payload).select('id').single();
        if (err) throw err;
        await logAudit(workspace.id, 'campaign.created', 'campaign', (data as { id: string }).id, { name: payload.name });
      }
      toast(editingCampaign ? 'Campaign updated.' : 'Campaign created.');
      setCampaignOpen(false);
      await refreshWorkspace();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingCampaign(false);
    }
  };

  const deleteCampaign = async (c: Campaign) => {
    if (!workspace) return;
    if (!window.confirm(`Delete the campaign "${c.name}"? Leads keep existing but lose their campaign link.`)) return;
    try {
      const { error: err } = await supabase.from('campaigns').delete().eq('id', c.id).eq('workspace_id', workspace.id);
      if (err) throw err;
      await logAudit(workspace.id, 'campaign.deleted', 'campaign', c.id, { name: c.name });
      toast('Campaign deleted.');
      await refreshWorkspace();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="Campaigns & Services"
        subtitle="Start with the QR menu campaign. Add more services and campaigns whenever you need them."
        actions={<button type="button" className="btn btn-ghost" onClick={() => void refreshWorkspace()}><RefreshCw size={16} /> Refresh</button>}
      />

      <section className="card">
        <div className="card-head">
          <h2><Sparkles size={17} /> Services</h2>
          <button type="button" className="btn btn-primary btn-sm" onClick={openServiceCreate}><Plus size={15} /> New service</button>
        </div>
        <p className="muted small">The service describes what you sell. It powers lead scoring, AI analysis, offers and messages. Edit the default template to match your business.</p>
        {services.length === 0 ? (
          <EmptyState icon={<Sparkles size={22} />} title="No services yet" body="Add the service you want to offer to local businesses." action={<button type="button" className="btn btn-primary" onClick={openServiceCreate}><Plus size={16} /> New service</button>} />
        ) : (
          <div className="list-cards">
            {services.map((s) => (
              <article key={s.id} className="item-card">
                <div className="item-head">
                  <div>
                    <h3>{s.name}</h3>
                    <div className="row gap wrap">
                      <Badge tone="neutral">{s.default_price !== null ? `${s.default_price} ${s.currency}` : 'No default price'}</Badge>
                      <Badge tone="neutral">{LANGUAGES.find((l) => l.value === s.language)?.label ?? s.language}</Badge>
                      <Badge tone="neutral">{TONES.find((t) => t.value === s.tone)?.label ?? s.tone}</Badge>
                    </div>
                  </div>
                  <div className="row gap">
                    <button type="button" className="icon-btn" title="Edit service" aria-label="Edit service" onClick={() => openServiceEdit(s)}><Pencil size={16} /></button>
                    <button type="button" className="icon-btn icon-btn-danger" title="Delete service" aria-label="Delete service" onClick={() => void deleteService(s)}><Trash2 size={16} /></button>
                  </div>
                </div>
                <p className="pre-line clamp-3">{s.description || 'No description yet.'}</p>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2><Megaphone size={17} /> Campaigns</h2>
          <button type="button" className="btn btn-primary btn-sm" onClick={openCampaignCreate}><Plus size={15} /> New campaign</button>
        </div>
        <p className="muted small">A campaign groups a target audience and a service. Discovery searches can be saved directly to a campaign.</p>
        {campaigns.length === 0 ? (
          <EmptyState icon={<Megaphone size={22} />} title="No campaigns yet" body="Create a campaign to group leads for a service and target area." action={<button type="button" className="btn btn-primary" onClick={openCampaignCreate}><Plus size={16} /> New campaign</button>} />
        ) : (
          <div className="list-cards">
            {campaigns.map((c) => {
              const service = services.find((s) => s.id === c.service_id);
              return (
                <article key={c.id} className="item-card">
                  <div className="item-head">
                    <div>
                      <h3>{c.name}</h3>
                      <div className="row gap wrap">
                        <Badge tone={c.status === 'active' ? 'success' : c.status === 'paused' ? 'warning' : 'neutral'}>{c.status}</Badge>
                        {service ? <Badge tone="violet">{service.name}</Badge> : null}
                        {c.category ? <Badge tone="neutral">{c.category}</Badge> : null}
                      </div>
                    </div>
                    <div className="row gap">
                      <button type="button" className="icon-btn" title="Edit campaign" aria-label="Edit campaign" onClick={() => openCampaignEdit(c)}><Pencil size={16} /></button>
                      <button type="button" className="icon-btn icon-btn-danger" title="Delete campaign" aria-label="Delete campaign" onClick={() => void deleteCampaign(c)}><Trash2 size={16} /></button>
                    </div>
                  </div>
                  <dl className="detail-grid compact">
                    <div><dt>Location</dt><dd>{[c.city, c.country].filter(Boolean).join(', ') || 'Not set'}</dd></div>
                    <div><dt>Target type</dt><dd>{c.target_type || 'Not set'}</dd></div>
                    <div><dt>Keywords</dt><dd>{c.keywords || 'None'}</dd></div>
                  </dl>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <Modal open={serviceOpen} title={editingService ? 'Edit service' : 'New service'} onClose={() => setServiceOpen(false)} wide footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => setServiceOpen(false)}>Cancel</button>
          <button type="submit" form="service-form" className="btn btn-primary" disabled={savingService}>{savingService ? 'Saving…' : 'Save service'}</button>
        </>
      }>
        <form id="service-form" onSubmit={saveService} noValidate>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="form-grid">
            <Field label="Service name *" htmlFor="svc-name" className="span-2">
              <input id="svc-name" type="text" value={serviceForm.name} onChange={(e) => setServiceForm({ ...serviceForm, name: e.target.value })} placeholder="e.g. Digital restaurant menus with QR codes" />
            </Field>
            <Field label="Description" htmlFor="svc-desc" className="span-2" hint="Explain what you deliver. The AI and templates use this text.">
              <textarea id="svc-desc" rows={4} value={serviceForm.description} onChange={(e) => setServiceForm({ ...serviceForm, description: e.target.value })} />
            </Field>
            <Field label="Default price (optional)" htmlFor="svc-price">
              <input id="svc-price" type="number" min="0" step="0.01" value={serviceForm.default_price} onChange={(e) => setServiceForm({ ...serviceForm, default_price: e.target.value })} />
            </Field>
            <Field label="Currency" htmlFor="svc-currency">
              <input id="svc-currency" type="text" maxLength={3} value={serviceForm.currency} onChange={(e) => setServiceForm({ ...serviceForm, currency: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Default language" htmlFor="svc-lang">
              <select id="svc-lang" value={serviceForm.language} onChange={(e) => setServiceForm({ ...serviceForm, language: e.target.value as Language })}>
                {LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </Field>
            <Field label="Default tone" htmlFor="svc-tone">
              <select id="svc-tone" value={serviceForm.tone} onChange={(e) => setServiceForm({ ...serviceForm, tone: e.target.value as Tone })}>
                {TONES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </Field>
          </div>
        </form>
      </Modal>

      <Modal open={campaignOpen} title={editingCampaign ? 'Edit campaign' : 'New campaign'} onClose={() => setCampaignOpen(false)} wide footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => setCampaignOpen(false)}>Cancel</button>
          <button type="submit" form="campaign-form" className="btn btn-primary" disabled={savingCampaign}>{savingCampaign ? 'Saving…' : 'Save campaign'}</button>
        </>
      }>
        <form id="campaign-form" onSubmit={saveCampaign} noValidate>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="form-grid">
            <Field label="Campaign name *" htmlFor="cmp-name" className="span-2">
              <input id="cmp-name" type="text" value={campaignForm.name} onChange={(e) => setCampaignForm({ ...campaignForm, name: e.target.value })} />
            </Field>
            <Field label="Service" htmlFor="cmp-service">
              <select id="cmp-service" value={campaignForm.service_id} onChange={(e) => setCampaignForm({ ...campaignForm, service_id: e.target.value })}>
                <option value="">No linked service</option>
                {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Status" htmlFor="cmp-status">
              <select id="cmp-status" value={campaignForm.status} onChange={(e) => setCampaignForm({ ...campaignForm, status: e.target.value as Campaign['status'] })}>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="archived">Archived</option>
              </select>
            </Field>
            <Field label="Business category" htmlFor="cmp-category">
              <input id="cmp-category" type="text" value={campaignForm.category} onChange={(e) => setCampaignForm({ ...campaignForm, category: e.target.value })} placeholder="Restaurant, Cafe…" />
            </Field>
            <Field label="Target customer type" htmlFor="cmp-target">
              <input id="cmp-target" type="text" value={campaignForm.target_type} onChange={(e) => setCampaignForm({ ...campaignForm, target_type: e.target.value })} />
            </Field>
            <Field label="City" htmlFor="cmp-city">
              <input id="cmp-city" type="text" value={campaignForm.city} onChange={(e) => setCampaignForm({ ...campaignForm, city: e.target.value })} />
            </Field>
            <Field label="Country" htmlFor="cmp-country">
              <input id="cmp-country" type="text" value={campaignForm.country} onChange={(e) => setCampaignForm({ ...campaignForm, country: e.target.value })} />
            </Field>
            <Field label="Keywords" htmlFor="cmp-keywords" className="span-2" hint="Comma separated search keywords.">
              <input id="cmp-keywords" type="text" value={campaignForm.keywords} onChange={(e) => setCampaignForm({ ...campaignForm, keywords: e.target.value })} />
            </Field>
          </div>
        </form>
      </Modal>
    </div>
  );
}
