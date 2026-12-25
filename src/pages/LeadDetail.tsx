import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Sparkles,
  Globe,
  Mail,
  Phone,
  ExternalLink,
  FileText,
  MessageSquare,
  CalendarClock,
  MessageSquareReply,
  StickyNote,
  Copy,
  Trash2,
  Pencil,
  Send,
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldCheck,
  Info,
  UserX,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { currencyError, errorMessage, isValidEmail, normalizeCurrency, safeHttpUrl, validateMessageInput, validateOfferInput } from '../lib/validation';
import { scoreLead, scoreBandLabel } from '../lib/scoring';
import { addDays, formatDate, formatDateTime, formatMoney, relativeTime, toDateInput } from '../lib/format';
import { generateAnalysis, generateFollowUp, generateMessage, generateOffer, generateReply } from '../lib/ai';
import { logAudit, logClientActivity } from '../lib/audit';
import {
  CHANNEL_LABELS,
  FOLLOWUP_STATUS_LABELS,
  LANGUAGES,
  LEAD_STATUSES,
  LEAD_STATUS_LABELS,
  LEAD_STATUS_TONE,
  MESSAGE_CHANNELS,
  MESSAGE_STATUS_LABELS,
  MESSAGE_STATUS_TONE,
  RESPONSE_LABELS,
  RESPONSE_TYPES,
  TONES,
  type CustomerResponse,
  type FollowUp,
  type FollowUpStatus,
  type Language,
  type Lead,
  type LeadActivity,
  type LeadAnalysis,
  type LeadNote,
  type MessageChannel,
  type MessageStatus,
  type Offer,
  type OfferContent,
  type OutreachMessage,
  type ResponseType,
  type Service,
  type Tone,
} from '../lib/types';
import { Badge, EmptyState, Field, Notice, ScorePill, Spinner } from '../components/ui';

const TABS = [
  { id: 'overview', label: 'Overview', icon: FileText },
  { id: 'analysis', label: 'AI Analysis', icon: Sparkles },
  { id: 'offers', label: 'Offers', icon: FileText },
  { id: 'messages', label: 'Messages', icon: MessageSquare },
  { id: 'followups', label: 'Follow-ups', icon: CalendarClock },
  { id: 'responses', label: 'Responses', icon: MessageSquareReply },
  { id: 'notes', label: 'Notes & Activity', icon: StickyNote },
] as const;

type TabId = (typeof TABS)[number]['id'];

function contactChannel(lead: Lead): MessageChannel {
  if (lead.email) return 'email';
  if (lead.whatsapp || lead.phone) return 'whatsapp';
  if (lead.instagram_url) return 'instagram';
  if (lead.facebook_url) return 'facebook';
  return 'email';
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export default function LeadDetail() {
  const { id } = useParams<{ id: string }>();
  const { workspace, services, settings } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [lead, setLead] = useState<Lead | null>(null);
  const [notes, setNotes] = useState<LeadNote[]>([]);
  const [activities, setActivities] = useState<LeadActivity[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [messages, setMessages] = useState<OutreachMessage[]>([]);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [responses, setResponses] = useState<CustomerResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<TabId>('overview');
  const [statusBusy, setStatusBusy] = useState(false);

  const loadAll = useCallback(async () => {
    if (!workspace || !id) return;
    setError('');
    try {
      const [leadRes, notesRes, actRes, offersRes, msgsRes, followRes, respRes] = await Promise.all([
        supabase.from('leads').select('*').eq('id', id).eq('workspace_id', workspace.id).maybeSingle(),
        supabase.from('lead_notes').select('*').eq('lead_id', id).eq('workspace_id', workspace.id).order('created_at', { ascending: false }),
        supabase.from('lead_activities').select('*').eq('lead_id', id).eq('workspace_id', workspace.id).order('created_at', { ascending: false }).limit(50),
        supabase.from('offers').select('*').eq('lead_id', id).eq('workspace_id', workspace.id).order('created_at', { ascending: false }),
        supabase.from('outreach_messages').select('*').eq('lead_id', id).eq('workspace_id', workspace.id).order('created_at', { ascending: false }),
        supabase.from('follow_ups').select('*').eq('lead_id', id).eq('workspace_id', workspace.id).order('due_date', { ascending: false }),
        supabase.from('customer_responses').select('*').eq('lead_id', id).eq('workspace_id', workspace.id).order('created_at', { ascending: false }),
      ]);
      if (leadRes.error) throw leadRes.error;
      if (!leadRes.data) {
        setLead(null);
        setError('This lead was not found in your workspace.');
        return;
      }
      setLead(leadRes.data as unknown as Lead);
      setNotes((notesRes.data as unknown as LeadNote[]) ?? []);
      setActivities((actRes.data as unknown as LeadActivity[]) ?? []);
      setOffers((offersRes.data as unknown as Offer[]) ?? []);
      setMessages((msgsRes.data as unknown as OutreachMessage[]) ?? []);
      setFollowUps((followRes.data as unknown as FollowUp[]) ?? []);
      setResponses((respRes.data as unknown as CustomerResponse[]) ?? []);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [workspace, id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const updateStatus = async (next: Lead['status']) => {
    if (!lead || !workspace) return;
    setStatusBusy(true);
    try {
      const { error: err } = await supabase.from('leads').update({ status: next }).eq('id', lead.id).eq('workspace_id', workspace.id);
      if (err) throw err;
      await logAudit(workspace.id, 'lead.status_changed', 'lead', lead.id, { from: lead.status, to: next });
      toast(`Status changed to ${LEAD_STATUS_LABELS[next]}.`);
      await loadAll();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setStatusBusy(false);
    }
  };

  const toggleOptOut = async () => {
    if (!lead || !workspace) return;
    const next = !lead.opted_out;
    try {
      const { error: err } = await supabase.from('leads').update({ opted_out: next }).eq('id', lead.id).eq('workspace_id', workspace.id);
      if (err) throw err;
      if (next) {
        await supabase.from('follow_ups').update({ status: 'cancelled' }).eq('lead_id', lead.id).eq('workspace_id', workspace.id).eq('status', 'pending');
      }
      await logClientActivity(workspace.id, lead.id, 'opt_out', next ? 'Prospect marked as opted out. Pending follow-ups cancelled.' : 'Opt-out flag removed.');
      toast(next ? 'Marked as opted out. Pending follow-ups cancelled.' : 'Opt-out flag removed.');
      await loadAll();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  if (loading) {
    return (
      <div className="page">
        <Spinner label="Loading lead profile…" />
      </div>
    );
  }

  if (!lead) {
    return (
      <div className="page">
        <Notice tone="danger">{error || 'Lead not found.'}</Notice>
        <Link to="/leads" className="btn btn-secondary">
          <ArrowLeft size={16} /> Back to leads
        </Link>
      </div>
    );
  }

  const primaryService = services[0] ?? null;
  const score = scoreLead(lead, primaryService);

  return (
    <div className="page">
      <div className="lead-top">
        <Link to="/leads" className="back-link">
          <ArrowLeft size={16} /> Back to leads
        </Link>
        <div className="lead-head-row">
          <div>
            <h1>{lead.business_name}</h1>
            <div className="lead-badges">
              <Badge tone={LEAD_STATUS_TONE[lead.status]}>{LEAD_STATUS_LABELS[lead.status]}</Badge>
              <ScorePill score={lead.quality_score} size="sm" />
              <Badge tone={lead.verification_status === 'verified' ? 'success' : lead.verification_status === 'partial' ? 'warning' : 'neutral'}>
                {lead.verification_status === 'verified' ? 'Verified source' : lead.verification_status === 'partial' ? 'Partly verified' : 'Unverified'}
              </Badge>
              {lead.opted_out ? <Badge tone="danger">Opted out</Badge> : null}
              {lead.analysis_method ? <Badge tone={lead.analysis_method === 'ai' ? 'violet' : 'neutral'}>{lead.analysis_method === 'ai' ? 'AI analysis' : 'Rule-based analysis'}</Badge> : null}
            </div>
          </div>
          <div className="lead-head-actions">
            <label className="inline-select">
              <span>Status</span>
              <select value={lead.status} onChange={(e) => void updateStatus(e.target.value as Lead['status'])} disabled={statusBusy}>
                {LEAD_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {LEAD_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-ghost" onClick={() => navigate(`/leads?edit=${lead.id}`)}>
              <Pencil size={15} /> Edit
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void loadAll()}>
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
        </div>
      </div>

      {error && lead ? <Notice tone="danger">{error}</Notice> : null}

      <div className="tabs" role="tablist" aria-label="Lead sections">
        {TABS.map((t) => {
          const Icon = t.icon;
          const count =
            t.id === 'offers' ? offers.length : t.id === 'messages' ? messages.length : t.id === 'followups' ? followUps.length : t.id === 'responses' ? responses.length : 0;
          return (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`tab ${tab === t.id ? 'tab-active' : ''}`} onClick={() => setTab(t.id)}>
              <Icon size={15} /> {t.label}
              {count > 0 ? <span className="tab-count">{count}</span> : null}
            </button>
          );
        })}
      </div>

      {tab === 'overview' ? (
        <div className="grid-2">
          <section className="card">
            <div className="card-head">
              <h2>Business profile</h2>
              <span className="muted small">Discovery date: {formatDate(lead.discovery_date)}</span>
            </div>
            <dl className="detail-grid">
              <div><dt>Category</dt><dd>{lead.category || <span className="muted">Unavailable</span>}</dd></div>
              <div><dt>Location</dt><dd>{[lead.city, lead.country].filter(Boolean).join(', ') || <span className="muted">Unavailable</span>}</dd></div>
              <div><dt>Target type</dt><dd>{lead.target_type || <span className="muted">—</span>}</dd></div>
              <div><dt>Website</dt><dd>{safeHttpUrl(lead.website) ? <a href={safeHttpUrl(lead.website) ?? undefined} target="_blank" rel="noreferrer noopener"><Globe size={14} /> {lead.website}</a> : <span className="muted">{lead.website ? 'Link hidden' : 'Unavailable'}</span>}</dd></div>
              <div><dt>Email</dt><dd>{lead.email && isValidEmail(lead.email) ? <a href={`mailto:${lead.email}`}><Mail size={14} /> {lead.email}</a> : <span className="muted">{lead.email || 'Unavailable'}</span>}</dd></div>
              <div><dt>Phone</dt><dd>{lead.phone ? <a href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`}><Phone size={14} /> {lead.phone}</a> : <span className="muted">Unavailable</span>}</dd></div>
              <div><dt>WhatsApp</dt><dd>{lead.whatsapp || <span className="muted">Unavailable</span>}</dd></div>
              <div><dt>Instagram</dt><dd>{safeHttpUrl(lead.instagram_url) ? <a href={safeHttpUrl(lead.instagram_url) ?? undefined} target="_blank" rel="noreferrer noopener"><ExternalLink size={14} /> Profile</a> : <span className="muted">Unavailable</span>}</dd></div>
              <div><dt>Facebook</dt><dd>{safeHttpUrl(lead.facebook_url) ? <a href={safeHttpUrl(lead.facebook_url) ?? undefined} target="_blank" rel="noreferrer noopener"><ExternalLink size={14} /> Page</a> : <span className="muted">Unavailable</span>}</dd></div>
              <div><dt>Source</dt><dd>{safeHttpUrl(lead.source_url) ? <a href={safeHttpUrl(lead.source_url) ?? undefined} target="_blank" rel="noreferrer noopener"><ExternalLink size={14} /> Public source</a> : <span className="muted">Not recorded</span>}</dd></div>
            </dl>
            {lead.notes ? (
              <div className="notes-block">
                <h3>Notes</h3>
                <p className="pre-line">{lead.notes}</p>
              </div>
            ) : null}
            <div className="row gap wrap">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('analysis')}>
                <Sparkles size={15} /> Analyze prospect
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('offers')}>
                <FileText size={15} /> Prepare offer
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('messages')}>
                <MessageSquare size={15} /> Write message
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('followups')}>
                <CalendarClock size={15} /> Schedule follow-up
              </button>
              <button type="button" className={`btn btn-sm ${lead.opted_out ? 'btn-ghost' : 'btn-danger-soft'}`} onClick={() => void toggleOptOut()}>
                <UserX size={15} /> {lead.opted_out ? 'Remove opt-out' : 'Mark as opted out'}
              </button>
            </div>
          </section>

          <div className="stack">
            <section className="card">
              <div className="card-head">
                <h2>Lead quality score</h2>
                <Badge tone={score.band === 'high' ? 'success' : score.band === 'medium' ? 'warning' : 'neutral'}>{scoreBandLabel(score.band)}</Badge>
              </div>
              <ul className="factor-list">
                {score.factors.map((f) => (
                  <li key={f.label}>
                    <div className="factor-head">
                      <span>{f.label}</span>
                      <strong>{f.points}/{f.max}</strong>
                    </div>
                    <div className="bar-track small">
                      <div className="bar-fill" style={{ width: `${(f.points / f.max) * 100}%`, background: f.points === f.max ? '#4F8CFF' : f.points > 0 ? '#8B5CF6' : '#334155' }} />
                    </div>
                    <span className="muted small">{f.detail}</span>
                  </li>
                ))}
              </ul>
              <p className="muted small">The score is a transparent checklist of available public information and category fit. It is not a guarantee of interest.</p>
            </section>

            {lead.ai_analysis ? (
              <section className="card">
                <div className="card-head">
                  <h2>Latest analysis</h2>
                  <Badge tone={lead.analysis_method === 'ai' ? 'violet' : 'neutral'}>{lead.analysis_method === 'ai' ? 'AI' : 'Rule-based'}</Badge>
                </div>
                <p>{lead.ai_analysis.summary}</p>
                {lead.ai_analysis.missing_information?.length ? (
                  <p className="muted small">Missing: {lead.ai_analysis.missing_information.join(', ')}</p>
                ) : null}
              </section>
            ) : (
              <section className="card">
                <div className="card-head"><h2>Next step</h2></div>
                <p className="muted">Run an analysis to list likely needs, missing information and a suggested offer. AI is optional; the app works with rule-based analysis when no AI key is set.</p>
              </section>
            )}
          </div>
        </div>
      ) : null}

      {tab === 'analysis' && workspace ? (
        <AnalysisTab
          lead={lead}
          services={services}
          workspaceId={workspace.id}
          onChanged={loadAll}
          onGoOffers={() => setTab('offers')}
          onGoMessages={() => setTab('messages')}
        />
      ) : null}

      {tab === 'offers' && workspace ? (
        <OffersTab lead={lead} services={services} workspaceId={workspace.id} offers={offers} onChanged={loadAll} onGoMessages={() => setTab('messages')} />
      ) : null}

      {tab === 'messages' && workspace ? (
        <MessagesTab lead={lead} services={services} workspaceId={workspace.id} offers={offers} messages={messages} onChanged={loadAll} onGoApprovals={() => navigate('/approvals')} />
      ) : null}

      {tab === 'followups' && workspace ? (
        <FollowUpsTab
          lead={lead}
          service={primaryService}
          workspaceId={workspace.id}
          followUps={followUps}
          responses={responses}
          defaultDays={settings?.follow_up_days ?? 3}
          onChanged={loadAll}
        />
      ) : null}

      {tab === 'responses' && workspace ? (
        <ResponsesTab lead={lead} service={primaryService} workspaceId={workspace.id} responses={responses} messages={messages} onChanged={loadAll} onGoApprovals={() => navigate('/approvals')} />
      ) : null}

      {tab === 'notes' && workspace ? (
        <NotesTab leadId={lead.id} workspaceId={workspace.id} notes={notes} activities={activities} onChanged={loadAll} />
      ) : null}
    </div>
  );
}

// ---------- Analysis ----------
function AnalysisTab({
  lead,
  services,
  workspaceId,
  onChanged,
  onGoOffers,
  onGoMessages,
}: {
  lead: Lead;
  services: Service[];
  workspaceId: string;
  onChanged: () => Promise<void>;
  onGoOffers: () => void;
  onGoMessages: () => void;
}) {
  const { toast } = useToast();
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const service = services.find((s) => s.id === serviceId) ?? services[0] ?? null;
  const analysis: LeadAnalysis | null = lead.ai_analysis;

  const run = async () => {
    setBusy(true);
    setNotice('');
    try {
      const result = await generateAnalysis(lead, service, workspaceId);
      const { error: err } = await supabase
        .from('leads')
        .update({
          ai_analysis: { ...result.content, method: result.method },
          analysis_method: result.method,
          status: lead.status === 'new' ? 'analyzed' : lead.status,
          quality_score: scoreLead(lead, service).score,
        })
        .eq('id', lead.id)
        .eq('workspace_id', workspaceId);
      if (err) throw err;
      await logClientActivity(workspaceId, lead.id, 'analysis', result.method === 'ai' ? 'Lead analyzed with AI.' : 'Lead analyzed with rule-based templates (AI not used).');
      await onChanged();
      if (result.notice) setNotice(result.notice);
      toast(result.method === 'ai' ? 'AI analysis saved.' : 'Rule-based analysis saved (AI not used).');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h2>AI Sales Intelligence</h2>
          {analysis ? <Badge tone={analysis.method === 'ai' || lead.analysis_method === 'ai' ? 'violet' : 'neutral'}>{lead.analysis_method === 'ai' ? 'Generated with AI' : 'Rule-based (AI not used)'}</Badge> : null}
        </div>
        <p className="muted small">
          The analysis uses only the stored facts for this lead and the service you select. It explains its reasoning and lists missing information. It never invents contact details or needs.
        </p>
        <div className="form-grid">
          <Field label="Service being offered" htmlFor="analysis-service" className="span-2">
            <select id="analysis-service" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="row gap wrap">
          <button type="button" className="btn btn-primary" onClick={() => void run()} disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
            {busy ? 'Analyzing…' : analysis ? 'Run analysis again' : 'Analyze this prospect'}
          </button>
          {analysis ? (
            <>
              <button type="button" className="btn btn-secondary" onClick={onGoOffers}><FileText size={15} /> Prepare offer</button>
              <button type="button" className="btn btn-secondary" onClick={onGoMessages}><MessageSquare size={15} /> Write message</button>
            </>
          ) : null}
        </div>
        {notice ? <Notice tone="warning">{notice}</Notice> : null}
      </section>

      {analysis ? (
        <div className="grid-2">
          <section className="card">
            <h3>Summary</h3>
            <p>{analysis.summary}</p>
            <h3>Why this prospect may be interested</h3>
            <p>{analysis.fit_reason || 'Not provided.'}</p>
            <h3>Suggested offer</h3>
            <p>{analysis.suggested_offer || 'Not provided.'}</p>
            <h3>Reasoning</h3>
            <p className="muted">{analysis.reasoning || 'Not provided.'}</p>
          </section>
          <section className="card">
            <h3>Observed signals</h3>
            {analysis.observed_signals?.length ? (
              <ul className="check-list">
                {analysis.observed_signals.map((s) => (
                  <li key={s}><CheckCircle2 size={15} /> {s}</li>
                ))}
              </ul>
            ) : (
              <p className="muted small">No public signals were found in the stored data.</p>
            )}
            <h3>Possible needs</h3>
            {analysis.likely_needs?.length ? (
              <ul className="check-list">
                {analysis.likely_needs.map((s) => (
                  <li key={s}><Sparkles size={15} /> {s}</li>
                ))}
              </ul>
            ) : (
              <p className="muted small">No likely needs suggested.</p>
            )}
            <h3>Missing information</h3>
            {analysis.missing_information?.length ? (
              <div className="row gap wrap">
                {analysis.missing_information.map((m) => (
                  <Badge key={m} tone="warning">{m}</Badge>
                ))}
              </div>
            ) : (
              <p className="muted small">No missing information listed.</p>
            )}
            <div className="analysis-score-row">
              <div>
                <span className="muted small">Deterministic score</span>
                <ScorePill score={lead.quality_score} />
              </div>
              <div>
                <span className="muted small">AI estimated quality</span>
                <ScorePill score={analysis.estimated_quality ?? 0} />
              </div>
            </div>
          </section>
        </div>
      ) : (
        <EmptyState icon={<Sparkles size={22} />} title="No analysis yet" body="Select a service and run the analysis. The result is saved on this lead and stays editable through your own notes." />
      )}
    </div>
  );
}

// ---------- Offers ----------
function OffersTab({
  lead,
  services,
  workspaceId,
  offers,
  onChanged,
  onGoMessages,
}: {
  lead: Lead;
  services: Service[];
  workspaceId: string;
  offers: Offer[];
  onChanged: () => Promise<void>;
  onGoMessages: () => void;
}) {
  const { toast } = useToast();
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const service = services.find((s) => s.id === serviceId) ?? services[0] ?? null;
  const [price, setPrice] = useState(service?.default_price ? String(service.default_price) : '');
  const [currency, setCurrency] = useState(service?.currency ?? 'EUR');
  const [language, setLanguage] = useState<Language>(service?.language ?? 'en');
  const [tone, setTone] = useState<Tone>(service?.tone ?? 'professional');
  const [needs, setNeeds] = useState((lead.ai_analysis?.likely_needs ?? []).join('; '));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [generatedBy, setGeneratedBy] = useState<'ai' | 'template' | 'manual'>('manual');
  const [draft, setDraft] = useState<OfferContent | null>(null);
  const [draftBenefits, setDraftBenefits] = useState('');

  const selectService = (id: string) => {
    setServiceId(id);
    const s = services.find((x) => x.id === id);
    if (s) {
      if (s.default_price) setPrice(String(s.default_price));
      setCurrency(s.currency);
      setLanguage(s.language);
      setTone(s.tone);
    }
  };

  const generate = async () => {
    const validation = validateOfferInput({ price, serviceName: service?.name ?? '', language, tone });
    const currencyIssue = currencyError(currency);
    if (currencyIssue) validation.currency = currencyIssue;
    if (Object.keys(validation).length > 0) {
      setErrors(validation);
      return;
    }
    setErrors({});
    setBusy(true);
    setNotice('');
    try {
      const result = await generateOffer(
        {
          lead,
          serviceName: service?.name ?? '',
          serviceDescription: service?.description ?? '',
          price: Number(price),
          currency: normalizeCurrency(currency, 'EUR'),
          language,
          tone,
          customerNeeds: needs,
        },
        workspaceId,
        lead.id,
      );
      setEditingId(null);
      setDraft(result.content);
      setDraftBenefits(result.content.benefits.join('\n'));
      setGeneratedBy(result.method === 'ai' ? 'ai' : 'template');
      if (result.notice) setNotice(result.notice);
      toast(result.method === 'ai' ? 'AI offer draft ready. Review and edit it before saving.' : 'Template offer draft ready. Review and edit it before saving.', 'info');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (offer: Offer) => {
    setEditingId(offer.id);
    setGeneratedBy(offer.generated_by);
    setDraft({
      title: offer.title,
      introduction: offer.introduction,
      problem: offer.problem,
      solution: offer.solution,
      benefits: offer.benefits,
      price_display: offer.price_display,
      call_to_action: offer.call_to_action,
    });
    setDraftBenefits((offer.benefits ?? []).join('\n'));
    setPrice(offer.price !== null ? String(offer.price) : '');
    setCurrency(offer.currency);
    setLanguage(offer.language);
    setTone(offer.tone);
    setNeeds(offer.customer_needs);
    setNotice('');
    window.scrollTo({ top: 220, behavior: 'smooth' });
  };

  const saveOffer = async () => {
    if (!draft) return;
    if (!draft.title.trim() || !draft.introduction.trim()) {
      toast('Offer title and introduction are required.', 'error');
      return;
    }
    const currencyIssue = currencyError(currency);
    if (currencyIssue) {
      setErrors({ ...errors, currency: currencyIssue });
      toast(currencyIssue, 'error');
      return;
    }
    setSaving(true);
    try {
      const benefitList = draftBenefits.split('\n').map((b) => b.trim()).filter(Boolean);
      const numericPrice = price.trim() !== '' && Number.isFinite(Number(price)) ? Number(price) : null;
      const payload = {
        workspace_id: workspaceId,
        lead_id: lead.id,
        service_id: service?.id ?? null,
        title: draft.title.trim(),
        introduction: draft.introduction.trim(),
        problem: draft.problem.trim(),
        solution: draft.solution.trim(),
        benefits: benefitList,
        price: numericPrice,
        currency: normalizeCurrency(currency, 'EUR'),
        price_display: draft.price_display.trim(),
        call_to_action: draft.call_to_action.trim(),
        customer_needs: needs.trim(),
        language,
        tone,
        status: 'saved',
        generated_by: editingId ? generatedBy : generatedBy,
      };
      let offerId = editingId;
      if (editingId) {
        const { error: err } = await supabase.from('offers').update(payload).eq('id', editingId).eq('workspace_id', workspaceId);
        if (err) throw err;
      } else {
        const { data, error: err } = await supabase.from('offers').insert(payload).select('id').single();
        if (err) throw err;
        offerId = (data as { id: string }).id;
      }
      if (['new', 'analyzed', 'qualified'].includes(lead.status)) {
        await supabase.from('leads').update({ status: 'offer_prepared' }).eq('id', lead.id).eq('workspace_id', workspaceId);
      }
      await logAudit(workspaceId, editingId ? 'offer.updated' : 'offer.created', 'offer', offerId, { lead_id: lead.id, generated_by: generatedBy });
      await logClientActivity(workspaceId, lead.id, 'offer', editingId ? 'Offer updated.' : 'Offer created.');
      toast('Offer saved.');
      setDraft(null);
      setEditingId(null);
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const deleteOffer = async (offer: Offer) => {
    if (!window.confirm(`Delete the offer "${offer.title}"?`)) return;
    try {
      const { error: err } = await supabase.from('offers').delete().eq('id', offer.id).eq('workspace_id', workspaceId);
      if (err) throw err;
      await logAudit(workspaceId, 'offer.deleted', 'offer', offer.id);
      toast('Offer deleted.');
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h2>AI Offer Generator</h2>
          <Badge tone="info">Editable before saving</Badge>
        </div>
        <p className="muted small">The price you enter is the only price used. The generator cannot add discounts, guarantees, testimonials or business achievements.</p>
        <div className="form-grid">
          <Field label="Service *" htmlFor="offer-service" error={errors.serviceName}>
            <select id="offer-service" value={serviceId} onChange={(e) => selectService(e.target.value)}>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Price *" htmlFor="offer-price" error={errors.price}>
            <input id="offer-price" type="number" min="0" step="0.01" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="e.g. 390" />
          </Field>
          <Field label="Currency" htmlFor="offer-currency" error={errors.currency} hint="3-letter code such as EUR, USD or MAD (DH becomes MAD).">
            <input id="offer-currency" type="text" maxLength={20} value={currency} placeholder="EUR" onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
          </Field>
          <Field label="Language" htmlFor="offer-language">
            <select id="offer-language" value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
              {LANGUAGES.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Tone" htmlFor="offer-tone">
            <select id="offer-tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)}>
              {TONES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Customer needs (optional)" htmlFor="offer-needs" className="span-2">
            <textarea id="offer-needs" rows={2} value={needs} onChange={(e) => setNeeds(e.target.value)} placeholder="Needs taken from the analysis or from your own conversation." />
          </Field>
        </div>
        <div className="row gap wrap">
          <button type="button" className="btn btn-primary" onClick={() => void generate()} disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
            {busy ? 'Generating…' : 'Generate offer'}
          </button>
          {draft ? <span className="muted small">Draft is {generatedBy === 'ai' ? 'AI-generated' : 'rule-based (AI not used)'}</span> : null}
        </div>
        {notice ? <Notice tone="warning">{notice}</Notice> : null}
      </section>

      {draft ? (
        <section className="card editor-card">
          <div className="card-head">
            <h2>{editingId ? 'Edit offer' : 'Review and edit offer'}</h2>
            <Badge tone={generatedBy === 'ai' ? 'violet' : 'neutral'}>{generatedBy === 'ai' ? 'AI draft' : 'Template draft'}</Badge>
          </div>
          <div className="form-grid">
            <Field label="Offer title" htmlFor="draft-title" className="span-2">
              <input id="draft-title" type="text" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </Field>
            <Field label="Introduction" htmlFor="draft-intro" className="span-2">
              <textarea id="draft-intro" rows={3} dir="auto" value={draft.introduction} onChange={(e) => setDraft({ ...draft, introduction: e.target.value })} />
            </Field>
            <Field label="Problem or opportunity" htmlFor="draft-problem">
              <textarea id="draft-problem" rows={4} dir="auto" value={draft.problem} onChange={(e) => setDraft({ ...draft, problem: e.target.value })} />
            </Field>
            <Field label="Proposed solution" htmlFor="draft-solution">
              <textarea id="draft-solution" rows={4} dir="auto" value={draft.solution} onChange={(e) => setDraft({ ...draft, solution: e.target.value })} />
            </Field>
            <Field label="Benefits (one per line)" htmlFor="draft-benefits" className="span-2">
              <textarea id="draft-benefits" rows={4} dir="auto" value={draftBenefits} onChange={(e) => setDraftBenefits(e.target.value)} />
            </Field>
            <Field label="Price line" htmlFor="draft-price">
              <input id="draft-price" type="text" value={draft.price_display} onChange={(e) => setDraft({ ...draft, price_display: e.target.value })} />
            </Field>
            <Field label="Call to action" htmlFor="draft-cta">
              <input id="draft-cta" type="text" dir="auto" value={draft.call_to_action} onChange={(e) => setDraft({ ...draft, call_to_action: e.target.value })} />
            </Field>
          </div>
          <div className="row gap wrap">
            <button type="button" className="btn btn-primary" onClick={() => void saveOffer()} disabled={saving}>
              {saving ? 'Saving…' : editingId ? 'Update offer' : 'Save offer'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => { setDraft(null); setEditingId(null); }}>
              Discard draft
            </button>
            {editingId ? <button type="button" className="btn btn-secondary" onClick={onGoMessages}><MessageSquare size={15} /> Write message</button> : null}
          </div>
        </section>
      ) : null}

      <section className="card">
        <div className="card-head">
          <h2>Saved offers</h2>
          <span className="muted small">{offers.length} saved</span>
        </div>
        {offers.length === 0 ? (
          <EmptyState icon={<FileText size={22} />} title="No offers yet" body="Generate an offer for this lead, edit it, then save it here." />
        ) : (
          <div className="list-cards">
            {offers.map((offer) => (
              <article key={offer.id} className="item-card">
                <div className="item-head">
                  <div>
                    <h3>{offer.title}</h3>
                    <div className="row gap wrap">
                      <Badge tone={offer.generated_by === 'ai' ? 'violet' : offer.generated_by === 'template' ? 'neutral' : 'info'}>
                        {offer.generated_by === 'ai' ? 'AI' : offer.generated_by === 'template' ? 'Template' : 'Manual'}
                      </Badge>
                      <Badge tone="neutral">{LANGUAGES.find((l) => l.value === offer.language)?.label ?? offer.language}</Badge>
                      <span className="muted small">{formatDateTime(offer.created_at)}</span>
                    </div>
                  </div>
                  <div className="row gap">
                    <button type="button" className="icon-btn" title="Edit offer" aria-label="Edit offer" onClick={() => startEdit(offer)}><Pencil size={16} /></button>
                    <button type="button" className="icon-btn icon-btn-danger" title="Delete offer" aria-label="Delete offer" onClick={() => void deleteOffer(offer)}><Trash2 size={16} /></button>
                  </div>
                </div>
                <p className="muted small">{offer.price_display || formatMoney(offer.price, offer.currency)}</p>
                <p className="pre-line clamp-3">{offer.introduction}</p>
                {offer.benefits?.length ? (
                  <ul className="mini-list">
                    {offer.benefits.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Messages ----------
function MessagesTab({
  lead,
  services,
  workspaceId,
  offers,
  messages,
  onChanged,
  onGoApprovals,
}: {
  lead: Lead;
  services: Service[];
  workspaceId: string;
  offers: Offer[];
  messages: OutreachMessage[];
  onChanged: () => Promise<void>;
  onGoApprovals: () => void;
}) {
  const { toast } = useToast();
  const [channel, setChannel] = useState<MessageChannel>(contactChannel(lead));
  const [language, setLanguage] = useState<Language>('en');
  const [tone, setTone] = useState<Tone>('professional');
  const [offerId, setOfferId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [proposedDate, setProposedDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [generatedBy, setGeneratedBy] = useState<'ai' | 'template' | 'manual'>('manual');
  const [editMessage, setEditMessage] = useState<OutreachMessage | null>(null);
  const [editSubject, setEditSubject] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editChannel, setEditChannel] = useState<MessageChannel>('email');
  const [editDate, setEditDate] = useState('');

  const offer = offers.find((o) => o.id === offerId) ?? null;
  const service = services[0] ?? null;

  const generate = async () => {
    setBusy(true);
    setNotice('');
    try {
      const result = await generateMessage(
        {
          lead,
          serviceName: service?.name ?? 'our service',
          serviceDescription: service?.description ?? '',
          channel,
          language,
          tone,
          price: offer?.price ?? null,
          currency: offer?.currency ?? 'EUR',
          offerTitle: offer?.title ?? '',
        },
        workspaceId,
        lead.id,
        offer?.id ?? null,
      );
      setSubject(result.content.subject);
      setBody(result.content.body);
      setGeneratedBy(result.method === 'ai' ? 'ai' : 'template');
      if (result.notice) setNotice(result.notice);
      toast(result.method === 'ai' ? 'AI message draft ready.' : 'Template message draft ready (AI not used).', 'info');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const save = async (submit: boolean) => {
    const validation = validateMessageInput({ body, channel, language, tone });
    if (Object.keys(validation).length > 0) {
      toast(Object.values(validation)[0], 'error');
      return;
    }
    setSaving(true);
    try {
      const status: MessageStatus = submit ? 'pending_approval' : 'draft';
      const { data, error: err } = await supabase
        .from('outreach_messages')
        .insert({
          workspace_id: workspaceId,
          lead_id: lead.id,
          offer_id: offer?.id ?? null,
          channel,
          language,
          tone,
          subject: channel === 'email' ? subject.trim() : '',
          body: body.trim(),
          status,
          proposed_send_date: proposedDate || null,
          generated_by: generatedBy,
        })
        .select('id')
        .single();
      if (err) throw err;
      if (submit && ['new', 'analyzed', 'qualified', 'offer_prepared'].includes(lead.status)) {
        await supabase.from('leads').update({ status: 'awaiting_approval' }).eq('id', lead.id).eq('workspace_id', workspaceId);
      }
      await logAudit(workspaceId, submit ? 'message.submitted_for_approval' : 'message.draft_saved', 'message', (data as { id: string }).id, { channel, generated_by: generatedBy });
      await logClientActivity(workspaceId, lead.id, 'message', submit ? `Message submitted for approval (${CHANNEL_LABELS[channel]}).` : `Message saved as draft (${CHANNEL_LABELS[channel]}).`);
      toast(submit ? 'Message sent to the Approval Center. Nothing is sent without your approval.' : 'Draft saved. Submit it for approval when ready.');
      setSubject('');
      setBody('');
      setNotice('');
      setGeneratedBy('manual');
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (m: OutreachMessage) => {
    setEditMessage(m);
    setEditSubject(m.subject);
    setEditBody(m.body);
    setEditChannel(m.channel);
    setEditDate(m.proposed_send_date ?? '');
  };

  const saveEdit = async () => {
    if (!editMessage) return;
    const validation = validateMessageInput({ body: editBody, channel: editChannel, language: editMessage.language, tone: editMessage.tone });
    if (Object.keys(validation).length > 0) {
      toast(Object.values(validation)[0], 'error');
      return;
    }
    try {
      const { error: err } = await supabase
        .from('outreach_messages')
        .update({
          subject: editChannel === 'email' ? editSubject.trim() : '',
          body: editBody.trim(),
          channel: editChannel,
          proposed_send_date: editDate || null,
        })
        .eq('id', editMessage.id)
        .eq('workspace_id', workspaceId);
      if (err) throw err;
      await logAudit(workspaceId, 'message.edited', 'message', editMessage.id);
      toast(editMessage.status === 'approved' ? 'Message edited. It needs approval again.' : 'Message updated.');
      setEditMessage(null);
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const deleteMessage = async (m: OutreachMessage) => {
    if (!window.confirm('Delete this message? Its approval record will be deleted too.')) return;
    try {
      const { error: err } = await supabase.from('outreach_messages').delete().eq('id', m.id).eq('workspace_id', workspaceId);
      if (err) throw err;
      await logAudit(workspaceId, 'message.deleted', 'message', m.id);
      toast('Message deleted.');
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h2>AI Message Writer</h2>
          <Badge tone="info">Human approval required</Badge>
        </div>
        <p className="muted small">Drafts use only verified lead fields. Messages are never sent automatically. Submit to the Approval Center for explicit review.</p>
        <div className="form-grid">
          <Field label="Channel" htmlFor="msg-channel">
            <select id="msg-channel" value={channel} onChange={(e) => setChannel(e.target.value as MessageChannel)}>
              {MESSAGE_CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {CHANNEL_LABELS[c]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Language" htmlFor="msg-language">
            <select id="msg-language" value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
              {LANGUAGES.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Tone" htmlFor="msg-tone">
            <select id="msg-tone" value={tone} onChange={(e) => setTone(e.target.value as Tone)}>
              {TONES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Link an offer (optional)" htmlFor="msg-offer">
            <select id="msg-offer" value={offerId} onChange={(e) => setOfferId(e.target.value)}>
              <option value="">No linked offer</option>
              {offers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="row gap wrap">
          <button type="button" className="btn btn-primary" onClick={() => void generate()} disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
            {busy ? 'Generating…' : 'Generate draft'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => { setSubject(''); setBody(''); setNotice(''); setGeneratedBy('manual'); }}>
            Clear editor
          </button>
          {body ? <span className="muted small">Draft source: {generatedBy === 'ai' ? 'AI' : generatedBy === 'template' ? 'rule-based template' : 'manual'}</span> : null}
        </div>
        {notice ? <Notice tone="warning">{notice}</Notice> : null}

        <div className="editor-block">
          {channel === 'email' ? (
            <Field label="Subject" htmlFor="msg-subject">
              <input id="msg-subject" type="text" dir="auto" value={subject} onChange={(e) => { setSubject(e.target.value); if (generatedBy !== 'manual') setGeneratedBy('manual'); }} placeholder="Email subject" />
            </Field>
          ) : null}
          <Field label="Message body" htmlFor="msg-body" hint="You can edit every part of the draft before saving.">
            <textarea id="msg-body" rows={10} dir="auto" value={body} onChange={(e) => { setBody(e.target.value); if (generatedBy !== 'manual') setGeneratedBy('manual'); }} placeholder="Generate a draft or write your own message." />
          </Field>
          <Field label="Proposed sending date (optional)" htmlFor="msg-date">
            <input id="msg-date" type="date" value={proposedDate} onChange={(e) => setProposedDate(e.target.value)} />
          </Field>
          <div className="row gap wrap">
            <button type="button" className="btn btn-secondary" onClick={() => void save(true)} disabled={saving || !body.trim()}>
              <Send size={15} /> {saving ? 'Saving…' : 'Submit for approval'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void save(false)} disabled={saving || !body.trim()}>
              Save as draft
            </button>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Messages for this lead</h2>
          <button type="button" className="btn btn-link" onClick={onGoApprovals}>Open Approval Center</button>
        </div>
        {messages.length === 0 ? (
          <EmptyState icon={<MessageSquare size={22} />} title="No messages yet" body="Generate a draft, edit it, then submit it for approval." />
        ) : (
          <div className="list-cards">
            {messages.map((m) => (
              <article key={m.id} className="item-card">
                <div className="item-head">
                  <div>
                    <h3>{m.subject || `${CHANNEL_LABELS[m.channel]} message`}</h3>
                    <div className="row gap wrap">
                      <Badge tone={MESSAGE_STATUS_TONE[m.status]}>{MESSAGE_STATUS_LABELS[m.status]}</Badge>
                      <Badge tone="neutral">{CHANNEL_LABELS[m.channel]}</Badge>
                      <Badge tone={m.generated_by === 'ai' ? 'violet' : 'neutral'}>{m.generated_by === 'ai' ? 'AI draft' : m.generated_by === 'template' ? 'Template draft' : 'Manual'}</Badge>
                      <span className="muted small">Generated {formatDateTime(m.generated_at)}</span>
                      {m.proposed_send_date ? <span className="muted small">Proposed: {formatDate(m.proposed_send_date)}</span> : null}
                      {m.sent_at ? <span className="muted small">Sent: {formatDateTime(m.sent_at)}</span> : null}
                    </div>
                  </div>
                  <div className="row gap">
                    <button type="button" className="icon-btn" title="Copy message" aria-label="Copy message" onClick={async () => { const ok = await copyToClipboard(m.body); toast(ok ? 'Message copied.' : 'Could not copy. Select the text manually.', ok ? 'success' : 'error'); }}>
                      <Copy size={16} />
                    </button>
                    <button type="button" className="icon-btn" title="Edit message" aria-label="Edit message" onClick={() => openEdit(m)}>
                      <Pencil size={16} />
                    </button>
                    <button type="button" className="icon-btn icon-btn-danger" title="Delete message" aria-label="Delete message" onClick={() => void deleteMessage(m)}>
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
                <p className="pre-line clamp-4" dir="auto">{m.body}</p>
                {m.status === 'approved' || m.status === 'sent' || m.status === 'manual_sent' ? (
                  <p className="muted small">
                    {m.status === 'approved' ? 'Approved. Open the Approval Center to copy, open the channel, or mark as manually sent.' : 'Sending was confirmed by the user.'}
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>

      {editMessage ? (
        <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && setEditMessage(null)}>
          <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label="Edit message">
            <div className="modal-head">
              <h2>Edit message</h2>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => setEditMessage(null)}><XCircle size={18} /></button>
            </div>
            <div className="modal-body">
              {editMessage.status === 'approved' || editMessage.status === 'sent' ? (
                <Notice tone="warning">This message was already approved. Saving content changes sends it back to pending approval.</Notice>
              ) : null}
              <div className="form-grid">
                <Field label="Channel" htmlFor="edit-channel">
                  <select id="edit-channel" value={editChannel} onChange={(e) => setEditChannel(e.target.value as MessageChannel)}>
                    {MESSAGE_CHANNELS.map((c) => (
                      <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Proposed sending date" htmlFor="edit-date">
                  <input id="edit-date" type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} />
                </Field>
                {editChannel === 'email' ? (
                  <Field label="Subject" htmlFor="edit-subject" className="span-2">
                    <input id="edit-subject" type="text" dir="auto" value={editSubject} onChange={(e) => setEditSubject(e.target.value)} />
                  </Field>
                ) : null}
                <Field label="Message body" htmlFor="edit-body" className="span-2">
                  <textarea id="edit-body" rows={10} dir="auto" value={editBody} onChange={(e) => setEditBody(e.target.value)} />
                </Field>
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setEditMessage(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={() => void saveEdit()}>Save changes</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------- Follow-ups ----------
function FollowUpsTab({
  lead,
  service,
  workspaceId,
  followUps,
  responses,
  defaultDays,
  onChanged,
}: {
  lead: Lead;
  service: Service | null;
  workspaceId: string;
  followUps: FollowUp[];
  responses: CustomerResponse[];
  defaultDays: number;
  onChanged: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [dueDate, setDueDate] = useState(toDateInput(addDays(defaultDays)));
  const [channel, setChannel] = useState<MessageChannel>(contactChannel(lead));
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  const hasReplied = responses.some((r) => r.response_type !== 'no_response');
  const blockedReason = lead.opted_out
    ? 'Follow-ups are blocked because this prospect opted out.'
    : hasReplied
      ? 'Follow-ups are blocked because this prospect has already replied.'
      : ['converted', 'not_interested', 'archived'].includes(lead.status)
        ? 'Follow-ups are blocked because this lead is closed.'
        : '';

  const draftWithAi = async () => {
    setBusy(true);
    setNotice('');
    try {
      const result = await generateFollowUp(
        { lead, serviceName: service?.name ?? 'our service', channel, language: 'en', tone: 'professional' },
        workspaceId,
        lead.id,
      );
      setSubject(result.content.subject);
      setBody(result.content.body);
      if (result.notice) setNotice(result.notice);
      toast(result.method === 'ai' ? 'Follow-up draft ready.' : 'Template follow-up draft ready (AI not used).', 'info');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const schedule = async (e: FormEvent) => {
    e.preventDefault();
    if (blockedReason) {
      toast(blockedReason, 'error');
      return;
    }
    if (!dueDate) {
      toast('Choose a due date.', 'error');
      return;
    }
    setSaving(true);
    setNotice('');
    try {
      const { data, error: err } = await supabase
        .from('follow_ups')
        .insert({
          workspace_id: workspaceId,
          lead_id: lead.id,
          due_date: new Date(dueDate).toISOString(),
          channel,
          draft_subject: subject.trim(),
          draft_body: body.trim(),
          status: 'pending',
        })
        .select('id')
        .single();
      if (err) {
        if (err.code === '23505') throw new Error('This lead already has a pending follow-up. Complete or cancel it first.');
        throw err;
      }
      await logAudit(workspaceId, 'follow_up.scheduled', 'follow_up', (data as { id: string }).id, { lead_id: lead.id, due_date: dueDate });
      await logClientActivity(workspaceId, lead.id, 'follow_up', `Follow-up scheduled for ${formatDateTime(new Date(dueDate).toISOString())}.`);
      if (new Date(dueDate).getTime() <= Date.now()) {
        await supabase.rpc('refresh_due_notifications', { p_workspace: workspaceId });
        window.dispatchEvent(new Event('nexora:notifications'));
      }
      toast('Follow-up scheduled.');
      setSubject('');
      setBody('');
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const updateFollowUp = async (f: FollowUp, status: FollowUpStatus) => {
    try {
      const { error: err } = await supabase
        .from('follow_ups')
        .update({ status, completed_at: status === 'completed' ? new Date().toISOString() : null })
        .eq('id', f.id)
        .eq('workspace_id', workspaceId);
      if (err) throw err;
      await logAudit(workspaceId, `follow_up.${status}`, 'follow_up', f.id);
      await logClientActivity(workspaceId, lead.id, 'follow_up', `Follow-up marked as ${status}.`);
      toast(`Follow-up marked as ${FOLLOWUP_STATUS_LABELS[status].toLowerCase()}.`);
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h2>Schedule a follow-up</h2>
          <Badge tone={blockedReason ? 'danger' : 'info'}>{blockedReason ? 'Blocked' : 'One pending follow-up per lead'}</Badge>
        </div>
        {blockedReason ? <Notice tone="warning">{blockedReason}</Notice> : null}
        <form onSubmit={schedule} noValidate>
          <div className="form-grid">
            <Field label="Due date and time" htmlFor="fu-date">
              <input id="fu-date" type="datetime-local" value={dueDate} onChange={(e) => setDueDate(e.target.value)} disabled={Boolean(blockedReason)} />
            </Field>
            <Field label="Channel" htmlFor="fu-channel">
              <select id="fu-channel" value={channel} onChange={(e) => setChannel(e.target.value as MessageChannel)} disabled={Boolean(blockedReason)}>
                {MESSAGE_CHANNELS.map((c) => (
                  <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>
                ))}
              </select>
            </Field>
            <Field label="Follow-up subject (email only)" htmlFor="fu-subject" className="span-2">
              <input id="fu-subject" type="text" dir="auto" value={subject} onChange={(e) => setSubject(e.target.value)} disabled={Boolean(blockedReason)} />
            </Field>
            <Field label="Follow-up draft" htmlFor="fu-body" className="span-2">
              <textarea id="fu-body" rows={6} dir="auto" value={body} onChange={(e) => setBody(e.target.value)} disabled={Boolean(blockedReason)} placeholder="Draft the follow-up message here or generate one." />
            </Field>
          </div>
          {notice ? <Notice tone="warning">{notice}</Notice> : null}
          <div className="row gap wrap">
            <button type="button" className="btn btn-secondary" onClick={() => void draftWithAi()} disabled={busy || Boolean(blockedReason)}>
              {busy ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />} {busy ? 'Drafting…' : 'Draft with AI'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving || Boolean(blockedReason)}>
              <CalendarClock size={15} /> {saving ? 'Scheduling…' : 'Schedule follow-up'}
            </button>
          </div>
        </form>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Follow-up history</h2>
          <span className="muted small">{followUps.length} total</span>
        </div>
        {followUps.length === 0 ? (
          <EmptyState icon={<CalendarClock size={22} />} title="No follow-ups yet" body="Schedule a follow-up to get a due reminder in your notifications." />
        ) : (
          <div className="list-cards">
            {followUps.map((f) => {
              const due = new Date(f.due_date).getTime() <= Date.now();
              return (
                <article key={f.id} className="item-card">
                  <div className="item-head">
                    <div>
                      <h3>{f.draft_subject || `${CHANNEL_LABELS[f.channel]} follow-up`}</h3>
                      <div className="row gap wrap">
                        <Badge tone={f.status === 'pending' ? (due ? 'danger' : 'warning') : f.status === 'completed' ? 'success' : 'neutral'}>
                          {f.status === 'pending' && due ? 'Due now' : FOLLOWUP_STATUS_LABELS[f.status]}
                        </Badge>
                        <Badge tone="neutral">{CHANNEL_LABELS[f.channel]}</Badge>
                        <span className="muted small">Due {formatDateTime(f.due_date)}</span>
                        {f.completed_at ? <span className="muted small">Completed {formatDateTime(f.completed_at)}</span> : null}
                      </div>
                    </div>
                  </div>
                  {f.draft_body ? <p className="pre-line clamp-4" dir="auto">{f.draft_body}</p> : <p className="muted small">No draft saved.</p>}
                  <div className="row gap wrap">
                    {f.status === 'pending' ? (
                      <>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void updateFollowUp(f, 'completed')}>
                          <CheckCircle2 size={14} /> Mark completed
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void updateFollowUp(f, 'cancelled')}>
                          Cancel
                        </button>
                      </>
                    ) : null}
                    {f.draft_body ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={async () => {
                          const ok = await copyToClipboard(f.draft_body);
                          toast(ok ? 'Follow-up draft copied.' : 'Could not copy.', ok ? 'success' : 'error');
                        }}
                      >
                        <Copy size={14} /> Copy draft
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Responses ----------
function ResponseCard({
  response,
  lead,
  service,
  workspaceId,
  onChanged,
  onGoApprovals,
}: {
  response: CustomerResponse;
  lead: Lead;
  service: Service | null;
  workspaceId: string;
  onChanged: () => Promise<void>;
  onGoApprovals: () => void;
}) {
  const { toast } = useToast();
  const [text, setText] = useState(response.suggested_reply);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);

  const suggest = async () => {
    setBusy(true);
    try {
      const result = await generateReply(
        {
          lead,
          responseType: response.response_type,
          responseContent: response.content,
          serviceName: service?.name ?? 'our service',
          language: 'en',
          tone: 'professional',
        },
        workspaceId,
        lead.id,
        response.id,
      );
      setText(result.content);
      await supabase.from('customer_responses').update({ suggested_reply: result.content }).eq('id', response.id).eq('workspace_id', workspaceId);
      toast(result.method === 'ai' ? 'AI reply suggestion ready. Review it before use.' : 'Template reply suggestion ready. Review it before use.', 'info');
      if (result.notice) toast(result.notice, 'error');
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveSuggestion = async () => {
    try {
      const { error: err } = await supabase.from('customer_responses').update({ suggested_reply: text.trim() }).eq('id', response.id).eq('workspace_id', workspaceId);
      if (err) throw err;
      toast('Reply suggestion saved.');
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const sendToApproval = async () => {
    if (!text.trim()) {
      toast('Write or generate a reply first.', 'error');
      return;
    }
    setSending(true);
    try {
      const channel = contactChannel(lead);
      const { data, error: err } = await supabase
        .from('outreach_messages')
        .insert({
          workspace_id: workspaceId,
          lead_id: lead.id,
          channel,
          language: 'en',
          tone: 'professional',
          subject: channel === 'email' ? `Re: your message — ${lead.business_name}` : '',
          body: text.trim(),
          status: 'pending_approval',
          generated_by: 'manual',
        })
        .select('id')
        .single();
      if (err) throw err;
      await logAudit(workspaceId, 'response.reply_submitted', 'message', (data as { id: string }).id, { response_id: response.id });
      await logClientActivity(workspaceId, lead.id, 'response', 'Reply suggestion submitted for approval.');
      toast('Reply added to the Approval Center. It will not be sent automatically.');
      await onChanged();
      onGoApprovals();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSending(false);
    }
  };

  return (
    <article className="item-card">
      <div className="item-head">
        <div>
          <h3>{RESPONSE_LABELS[response.response_type]}</h3>
          <div className="row gap wrap">
            <span className="muted small">{formatDateTime(response.received_at)}</span>
          </div>
        </div>
      </div>
      {response.content ? <p className="pre-line">{response.content}</p> : <p className="muted small">No message content recorded.</p>}
      <div className="reply-box">
        <div className="card-head">
          <h3>Suggested reply</h3>
          <span className="muted small">Not sent automatically</span>
        </div>
        <textarea rows={5} dir="auto" value={text} onChange={(e) => setText(e.target.value)} placeholder="Generate a suggested reply, then review and edit it." aria-label="Suggested reply" />
        <div className="row gap wrap">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void suggest()} disabled={busy}>
            {busy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {busy ? 'Drafting…' : 'Suggest reply'}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void saveSuggestion()} disabled={!text.trim()}>Save suggestion</button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={async () => {
              const ok = await copyToClipboard(text);
              toast(ok ? 'Reply copied.' : 'Could not copy.', ok ? 'success' : 'error');
            }}
            disabled={!text.trim()}
          >
            <Copy size={14} /> Copy
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void sendToApproval()} disabled={sending || !text.trim()}>
            <ShieldCheck size={14} /> {sending ? 'Adding…' : 'Send to Approval Center'}
          </button>
        </div>
      </div>
    </article>
  );
}

function ResponsesTab({
  lead,
  service,
  workspaceId,
  responses,
  messages,
  onChanged,
  onGoApprovals,
}: {
  lead: Lead;
  service: Service | null;
  workspaceId: string;
  responses: CustomerResponse[];
  messages: OutreachMessage[];
  onChanged: () => Promise<void>;
  onGoApprovals: () => void;
}) {
  const { toast } = useToast();
  const [type, setType] = useState<ResponseType>('positive');
  const [content, setContent] = useState('');
  const [messageId, setMessageId] = useState('');
  const [saving, setSaving] = useState(false);

  const addResponse = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const { error: err } = await supabase.from('customer_responses').insert({
        workspace_id: workspaceId,
        lead_id: lead.id,
        message_id: messageId || null,
        response_type: type,
        content: content.trim(),
      });
      if (err) throw err;
      await logAudit(workspaceId, 'response.recorded', 'response', null, { lead_id: lead.id, response_type: type });
      await logClientActivity(workspaceId, lead.id, 'response', `Customer response recorded: ${RESPONSE_LABELS[type]}.`);
      toast('Response recorded. Lead status and follow-ups were updated automatically.');
      setContent('');
      setMessageId('');
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h2>Record a customer response</h2>
          <Badge tone="info">Updates lead status</Badge>
        </div>
        <p className="muted small">
          Positive → Interested · Negative → Not interested · More info → Response received · Meeting or purchase interest → Negotiation. Any real reply cancels pending follow-ups.
        </p>
        <form onSubmit={addResponse}>
          <div className="form-grid">
            <Field label="Response type" htmlFor="resp-type">
              <select id="resp-type" value={type} onChange={(e) => setType(e.target.value as ResponseType)}>
                {RESPONSE_TYPES.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Related message (optional)" htmlFor="resp-message">
              <select id="resp-message" value={messageId} onChange={(e) => setMessageId(e.target.value)}>
                <option value="">None</option>
                {messages.filter((m) => ['sent', 'manual_sent'].includes(m.status)).map((m) => (
                  <option key={m.id} value={m.id}>{CHANNEL_LABELS[m.channel]} · {formatDate(m.sent_at)}</option>
                ))}
              </select>
            </Field>
            <Field label="What did the prospect say? (optional)" htmlFor="resp-content" className="span-2">
              <textarea id="resp-content" rows={3} dir="auto" value={content} onChange={(e) => setContent(e.target.value)} placeholder="Record the response facts only." />
            </Field>
          </div>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <MessageSquareReply size={15} /> {saving ? 'Recording…' : 'Record response'}
          </button>
        </form>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Response history</h2>
          <span className="muted small">{responses.length} recorded</span>
        </div>
        {responses.length === 0 ? (
          <EmptyState icon={<MessageSquareReply size={22} />} title="No responses yet" body="Record a reply here when a prospect answers." />
        ) : (
          <div className="list-cards">
            {responses.map((r) => (
              <ResponseCard
                key={r.id}
                response={r}
                lead={lead}
                service={service}
                workspaceId={workspaceId}
                onChanged={onChanged}
                onGoApprovals={onGoApprovals}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- Notes & activity ----------
function NotesTab({
  leadId,
  workspaceId,
  notes,
  activities,
  onChanged,
}: {
  leadId: string;
  workspaceId: string;
  notes: LeadNote[];
  activities: LeadActivity[];
  onChanged: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);

  const addNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!content.trim()) {
      toast('Write a note first.', 'error');
      return;
    }
    setSaving(true);
    try {
      const { error: err } = await supabase.from('lead_notes').insert({ workspace_id: workspaceId, lead_id: leadId, content: content.trim() });
      if (err) throw err;
      await logClientActivity(workspaceId, leadId, 'note', 'Note added.');
      setContent('');
      toast('Note added.');
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid-2">
      <section className="card">
        <div className="card-head">
          <h2>Lead notes</h2>
          <span className="muted small">{notes.length} notes</span>
        </div>
        <form onSubmit={addNote}>
          <Field label="Add a note" htmlFor="note-content" hint="Record facts only. Do not store passwords or sensitive data.">
            <textarea id="note-content" rows={3} value={content} onChange={(e) => setContent(e.target.value)} placeholder="e.g. I called the restaurant and the manager asked for a price by email." />
          </Field>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Add note'}</button>
        </form>
        {notes.length === 0 ? (
          <p className="muted small">No notes yet.</p>
        ) : (
          <ul className="note-list">
            {notes.map((n) => (
              <li key={n.id}>
                <p className="pre-line">{n.content}</p>
                <span className="muted small">{formatDateTime(n.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card">
        <div className="card-head">
          <h2>Activity history</h2>
          <span className="muted small">Audit trail</span>
        </div>
        {activities.length === 0 ? (
          <EmptyState icon={<Info size={22} />} title="No activity yet" body="Actions on this lead will appear here." />
        ) : (
          <ul className="activity-list">
            {activities.map((a) => (
              <li key={a.id}>
                <span className="activity-dot" />
                <div>
                  <p>{a.description}</p>
                  <span className="muted small">{relativeTime(a.created_at)} · {formatDateTime(a.created_at)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
