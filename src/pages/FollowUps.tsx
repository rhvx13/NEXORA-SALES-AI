import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  CalendarClock,
  Plus,
  CheckCircle2,
  Copy,
  ExternalLink,
  Sparkles,
  Loader2,
  RefreshCw,
  AlertTriangle,
  Bell,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { generateFollowUp } from '../lib/ai';
import { errorMessage, isValidEmail, safeHttpUrl } from '../lib/validation';
import { addDays, formatDate, formatDateTime, toDateInput } from '../lib/format';
import { logAudit, logClientActivity } from '../lib/audit';
import {
  CHANNEL_LABELS,
  FOLLOWUP_STATUS_LABELS,
  MESSAGE_CHANNELS,
  type FollowUp,
  type FollowUpStatus,
  type Lead,
  type MessageChannel,
} from '../lib/types';
import { Badge, EmptyState, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui';

type FollowUpRow = FollowUp & {
  lead?: Pick<Lead, 'id' | 'business_name' | 'status' | 'opted_out' | 'email' | 'phone' | 'whatsapp' | 'instagram_url' | 'facebook_url'> | Pick<Lead, 'id' | 'business_name' | 'status' | 'opted_out' | 'email' | 'phone' | 'whatsapp' | 'instagram_url' | 'facebook_url'>[] | null;
};

type LeadRow = Pick<Lead, 'id' | 'business_name' | 'city' | 'country' | 'status' | 'opted_out' | 'email' | 'phone' | 'whatsapp' | 'instagram_url' | 'facebook_url' | 'category' | 'website' | 'notes' | 'source_url' | 'verification_status'>;

const FILTERS = [
  { id: 'pending', label: 'Pending' },
  { id: 'due', label: 'Due now' },
  { id: 'history', label: 'History' },
  { id: 'all', label: 'All' },
] as const;
type FilterId = (typeof FILTERS)[number]['id'];

function unwrapLead(row: FollowUpRow) {
  if (!row.lead) return null;
  return Array.isArray(row.lead) ? row.lead[0] ?? null : row.lead;
}

function openUrl(lead: ReturnType<typeof unwrapLead>, channel: MessageChannel): string | null {
  if (!lead) return null;
  if (channel === 'email') return lead.email && isValidEmail(lead.email) ? `mailto:${lead.email}` : null;
  if (channel === 'whatsapp') {
    const raw = lead.whatsapp || lead.phone;
    if (!raw) return null;
    const digits = raw.replace(/[^\d]/g, '');
    return digits ? `https://wa.me/${digits}` : null;
  }
  if (channel === 'instagram') return safeHttpUrl(lead.instagram_url);
  if (channel === 'facebook') return safeHttpUrl(lead.facebook_url);
  return null;
}

export default function FollowUps() {
  const { workspace, settings, services } = useAuth();
  const { toast } = useToast();
  const [followUps, setFollowUps] = useState<FollowUpRow[]>([]);
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<FilterId>('pending');
  const [addOpen, setAddOpen] = useState(false);
  const [leadId, setLeadId] = useState('');
  const [dueDate, setDueDate] = useState(toDateInput(addDays(settings?.follow_up_days ?? 3)));
  const [channel, setChannel] = useState<MessageChannel>('email');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [aiNotice, setAiNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspace) return;
    setError('');
    try {
      const [fuRes, leadRes] = await Promise.all([
        supabase
          .from('follow_ups')
          .select('*, lead:leads(id, business_name, status, opted_out, email, phone, whatsapp, instagram_url, facebook_url)')
          .eq('workspace_id', workspace.id)
          .order('due_date', { ascending: true }),
        supabase
          .from('leads')
          .select('id, business_name, city, country, status, opted_out, email, phone, whatsapp, instagram_url, facebook_url, category, website, notes, source_url, verification_status')
          .eq('workspace_id', workspace.id)
          .order('business_name', { ascending: true }),
      ]);
      if (fuRes.error) throw fuRes.error;
      setFollowUps((fuRes.data as unknown as FollowUpRow[]) ?? []);
      setLeads((leadRes.data as unknown as LeadRow[]) ?? []);
      await supabase.rpc('refresh_due_notifications', { p_workspace: workspace.id });
      window.dispatchEvent(new Event('nexora:notifications'));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const now = Date.now();
  const counts = useMemo(() => {
    const pending = followUps.filter((f) => f.status === 'pending');
    return {
      pending: pending.length,
      due: pending.filter((f) => new Date(f.due_date).getTime() <= now).length,
      history: followUps.filter((f) => f.status !== 'pending').length,
      all: followUps.length,
    };
  }, [followUps, now]);

  const filtered = useMemo(() => {
    if (filter === 'all') return followUps;
    if (filter === 'pending') return followUps.filter((f) => f.status === 'pending');
    if (filter === 'due') return followUps.filter((f) => f.status === 'pending' && new Date(f.due_date).getTime() <= now);
    return followUps.filter((f) => f.status !== 'pending');
  }, [followUps, filter, now]);

  const selectedLead = leads.find((l) => l.id === leadId) ?? null;

  const selectLead = (id: string) => {
    setLeadId(id);
    const lead = leads.find((l) => l.id === id);
    if (lead) {
      if (lead.email) setChannel('email');
      else if (lead.whatsapp || lead.phone) setChannel('whatsapp');
      else if (lead.instagram_url) setChannel('instagram');
      else if (lead.facebook_url) setChannel('facebook');
    }
  };

  const draft = async () => {
    if (!selectedLead) {
      setFormError('Choose a lead first.');
      return;
    }
    setBusy(true);
    setAiNotice('');
    setFormError('');
    try {
      const result = await generateFollowUp(
        { lead: selectedLead, serviceName: services[0]?.name ?? 'our service', channel, language: 'en', tone: 'professional' },
        workspace!.id,
        selectedLead.id,
      );
      setSubject(result.content.subject);
      setBody(result.content.body);
      if (result.notice) setAiNotice(result.notice);
      toast(result.method === 'ai' ? 'AI follow-up draft ready.' : 'Template follow-up draft ready (AI not used).', 'info');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const schedule = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    setFormError('');
    if (!leadId) {
      setFormError('Choose a lead.');
      return;
    }
    if (!dueDate) {
      setFormError('Choose a due date.');
      return;
    }
    setSaving(true);
    try {
      const { data, error: err } = await supabase
        .from('follow_ups')
        .insert({ workspace_id: workspace.id, lead_id: leadId, due_date: new Date(dueDate).toISOString(), channel, draft_subject: subject.trim(), draft_body: body.trim(), status: 'pending' })
        .select('id')
        .single();
      if (err) {
        if (err.code === '23505') throw new Error('This lead already has a pending follow-up. Complete or cancel it first.');
        throw err;
      }
      await logAudit(workspace.id, 'follow_up.scheduled', 'follow_up', (data as { id: string }).id, { lead_id: leadId, due_date: dueDate });
      await logClientActivity(workspace.id, leadId, 'follow_up', `Follow-up scheduled for ${formatDateTime(new Date(dueDate).toISOString())}.`);
      if (new Date(dueDate).getTime() <= Date.now()) {
        await supabase.rpc('refresh_due_notifications', { p_workspace: workspace.id });
        window.dispatchEvent(new Event('nexora:notifications'));
      }
      toast('Follow-up scheduled.');
      setAddOpen(false);
      setLeadId('');
      setSubject('');
      setBody('');
      await load();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const updateStatus = async (f: FollowUpRow, status: FollowUpStatus) => {
    if (!workspace) return;
    setBusyId(f.id);
    try {
      const { error: err } = await supabase
        .from('follow_ups')
        .update({ status, completed_at: status === 'completed' ? new Date().toISOString() : null })
        .eq('id', f.id)
        .eq('workspace_id', workspace.id);
      if (err) throw err;
      await logAudit(workspace.id, `follow_up.${status}`, 'follow_up', f.id, { lead_id: f.lead_id });
      await logClientActivity(workspace.id, f.lead_id, 'follow_up', `Follow-up marked as ${status}.`);
      toast(`Follow-up marked as ${FOLLOWUP_STATUS_LABELS[status].toLowerCase()}.`);
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="Follow-up Manager"
        subtitle="Schedule follow-ups, get due reminders and stop automatically when a prospect replies or opts out."
        actions={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => void load()}>
              <RefreshCw size={16} /> Refresh
            </button>
            <button type="button" className="btn btn-primary" onClick={() => { setAddOpen(true); setFormError(''); setAiNotice(''); }}>
              <Plus size={16} /> Schedule follow-up
            </button>
          </>
        }
      />

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <div className="pill-tabs" role="tablist" aria-label="Follow-up filters">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={`pill-tab ${filter === f.id ? 'pill-tab-active' : ''}`} onClick={() => setFilter(f.id)}>
            {f.label} <span className="tab-count">{counts[f.id]}</span>
          </button>
        ))}
      </div>

      {counts.due > 0 ? (
        <Notice tone="warning">
          <Bell size={15} /> <strong>{counts.due} follow-up{counts.due > 1 ? 's are' : ' is'} due now.</strong> Due reminders were added to your in-app notifications. Email reminders are not sent because no email provider is configured.
        </Notice>
      ) : null}

      {loading ? (
        <Spinner label="Loading follow-ups…" />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<CalendarClock size={22} />}
          title={filter === 'pending' ? 'No pending follow-ups' : 'No follow-ups in this view'}
          body="Schedule a follow-up for a lead that has not replied yet. Follow-ups are blocked for prospects who replied, opted out or closed."
          action={<button type="button" className="btn btn-primary" onClick={() => setAddOpen(true)}><Plus size={16} /> Schedule follow-up</button>}
        />
      ) : (
        <div className="list-cards">
          {filtered.map((f) => {
            const lead = unwrapLead(f);
            const due = f.status === 'pending' && new Date(f.due_date).getTime() <= Date.now();
            const href = lead ? openUrl(lead, f.channel) : null;
            const busyRow = busyId === f.id;
            return (
              <article key={f.id} className="card item-card">
                <div className="item-head">
                  <div>
                    <h3>{lead ? <Link to={`/leads/${lead.id}`} className="lead-name">{lead.business_name}</Link> : 'Unknown prospect'}</h3>
                    <div className="row gap wrap">
                      <Badge tone={f.status === 'pending' ? (due ? 'danger' : 'warning') : f.status === 'completed' ? 'success' : 'neutral'}>
                        {f.status === 'pending' && due ? 'Due now' : FOLLOWUP_STATUS_LABELS[f.status]}
                      </Badge>
                      <Badge tone="neutral">{CHANNEL_LABELS[f.channel]}</Badge>
                      <span className="muted small">Due {formatDateTime(f.due_date)}</span>
                      {f.completed_at ? <span className="muted small">Completed {formatDate(f.completed_at)}</span> : null}
                    </div>
                  </div>
                  <div className="row gap">
                    {lead ? <Link to={`/leads/${lead.id}`} className="btn btn-ghost btn-sm">Open lead</Link> : null}
                  </div>
                </div>
                {f.draft_subject ? <h4 className="msg-subject" dir="auto">{f.draft_subject}</h4> : null}
                {f.draft_body ? <p className="pre-line clamp-5" dir="auto">{f.draft_body}</p> : <p className="muted small">No draft saved for this follow-up.</p>}
                <div className="row gap wrap">
                  {f.status === 'pending' ? (
                    <>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void updateStatus(f, 'completed')} disabled={busyRow}>
                        <CheckCircle2 size={14} /> Mark completed
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => void updateStatus(f, 'cancelled')} disabled={busyRow}>
                        Cancel
                      </button>
                    </>
                  ) : null}
                  {f.draft_body ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(f.draft_body);
                          toast('Follow-up draft copied.');
                        } catch {
                          toast('Could not copy automatically.', 'error');
                        }
                      }}
                    >
                      <Copy size={14} /> Copy draft
                    </button>
                  ) : null}
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer noopener" className="btn btn-ghost btn-sm">
                      <ExternalLink size={14} /> Open {CHANNEL_LABELS[f.channel]}
                    </a>
                  ) : null}
                  <span className="muted small">Sending is manual. Mark completed after you send.</span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Modal open={addOpen} title="Schedule a follow-up" onClose={() => setAddOpen(false)} wide footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => setAddOpen(false)}>Cancel</button>
          <button type="submit" form="followup-form" className="btn btn-primary" disabled={saving}>{saving ? 'Scheduling…' : 'Schedule follow-up'}</button>
        </>
      }>
        <form id="followup-form" onSubmit={schedule} noValidate>
          {formError ? <Notice tone="danger">{formError}</Notice> : null}
          <div className="form-grid">
            <Field label="Lead *" htmlFor="fu-lead" className="span-2" hint="Follow-ups are refused for leads that replied, opted out or are closed.">
              <select id="fu-lead" value={leadId} onChange={(e) => selectLead(e.target.value)}>
                <option value="">Choose a lead…</option>
                {leads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.business_name}{l.city ? ` — ${l.city}` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Due date and time *" htmlFor="fu-date">
              <input id="fu-date" type="datetime-local" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
            <Field label="Channel" htmlFor="fu-channel">
              <select id="fu-channel" value={channel} onChange={(e) => setChannel(e.target.value as MessageChannel)}>
                {MESSAGE_CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}
              </select>
            </Field>
            <Field label="Subject (email only)" htmlFor="fu-subject" className="span-2">
              <input id="fu-subject" type="text" dir="auto" value={subject} onChange={(e) => setSubject(e.target.value)} />
            </Field>
            <Field label="Follow-up draft" htmlFor="fu-body" className="span-2">
              <textarea id="fu-body" rows={6} dir="auto" value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write the follow-up or generate a draft." />
            </Field>
          </div>
          {aiNotice ? <Notice tone="warning">{aiNotice}</Notice> : null}
          <button type="button" className="btn btn-secondary" onClick={() => void draft()} disabled={busy}>
            {busy ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />} {busy ? 'Drafting…' : 'Draft with AI'}
          </button>
          {selectedLead && (selectedLead.opted_out || ['converted', 'not_interested', 'archived'].includes(selectedLead.status)) ? (
            <Notice tone="warning"><AlertTriangle size={15} /> This lead is opted out or closed. The database will refuse a new pending follow-up.</Notice>
          ) : null}
        </form>
      </Modal>
    </div>
  );
}
