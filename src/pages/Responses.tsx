import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquareReply, Sparkles, Loader2, Copy, ShieldCheck, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { generateReply } from '../lib/ai';
import { errorMessage } from '../lib/validation';
import { formatDateTime } from '../lib/format';
import { logAudit, logClientActivity } from '../lib/audit';
import {
  CHANNEL_LABELS,
  RESPONSE_LABELS,
  RESPONSE_TYPES,
  type CustomerResponse,
  type Lead,
  type MessageChannel,
  type ResponseType,
} from '../lib/types';
import { Badge, EmptyState, Field, Notice, PageHeader, Spinner } from '../components/ui';

type ResponseRow = CustomerResponse & {
  lead?: Pick<Lead, 'id' | 'business_name' | 'status' | 'email' | 'phone' | 'whatsapp' | 'instagram_url' | 'facebook_url'> | Pick<Lead, 'id' | 'business_name' | 'status' | 'email' | 'phone' | 'whatsapp' | 'instagram_url' | 'facebook_url'>[] | null;
};
type LeadRow = Pick<Lead, 'id' | 'business_name' | 'status' | 'email' | 'phone' | 'whatsapp' | 'instagram_url' | 'facebook_url'>;

function unwrapLead(row: ResponseRow) {
  if (!row.lead) return null;
  return Array.isArray(row.lead) ? row.lead[0] ?? null : row.lead;
}

function pickChannel(lead: LeadRow): MessageChannel {
  if (lead.email) return 'email';
  if (lead.whatsapp || lead.phone) return 'whatsapp';
  if (lead.instagram_url) return 'instagram';
  if (lead.facebook_url) return 'facebook';
  return 'email';
}

const TONE_BY_TYPE: Record<ResponseType, 'success' | 'danger' | 'neutral' | 'warning' | 'violet' | 'primary'> = {
  positive: 'success',
  negative: 'danger',
  no_response: 'neutral',
  more_info: 'warning',
  meeting_request: 'violet',
  purchase_interest: 'primary',
};

export default function Responses() {
  const { workspace, services } = useAuth();
  const { toast } = useToast();
  const [responses, setResponses] = useState<ResponseRow[]>([]);
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [leadId, setLeadId] = useState('');
  const [type, setType] = useState<ResponseType>('positive');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspace) return;
    setError('');
    try {
      const [respRes, leadRes] = await Promise.all([
        supabase
          .from('customer_responses')
          .select('*, lead:leads(id, business_name, status, email, phone, whatsapp, instagram_url, facebook_url)')
          .eq('workspace_id', workspace.id)
          .order('created_at', { ascending: false }),
        supabase
          .from('leads')
          .select('id, business_name, status, email, phone, whatsapp, instagram_url, facebook_url')
          .eq('workspace_id', workspace.id)
          .order('business_name', { ascending: true }),
      ]);
      if (respRes.error) throw respRes.error;
      const rows = (respRes.data as unknown as ResponseRow[]) ?? [];
      setResponses(rows);
      setLeads((leadRes.data as unknown as LeadRow[]) ?? []);
      setReplyDrafts(Object.fromEntries(rows.map((r) => [r.id, r.suggested_reply ?? ''])));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const addResponse = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    if (!leadId) {
      toast('Choose a lead first.', 'error');
      return;
    }
    setSaving(true);
    try {
      const { error: err } = await supabase.from('customer_responses').insert({
        workspace_id: workspace.id,
        lead_id: leadId,
        response_type: type,
        content: content.trim(),
      });
      if (err) throw err;
      const lead = leads.find((l) => l.id === leadId);
      await logAudit(workspace.id, 'response.recorded', 'response', null, { lead_id: leadId, response_type: type });
      await logClientActivity(workspace.id, leadId, 'response', `Customer response recorded: ${RESPONSE_LABELS[type]}.`);
      toast('Response recorded. Lead status and follow-ups were updated.');
      setContent('');
      setLeadId('');
      void lead;
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const suggest = async (row: ResponseRow) => {
    if (!workspace) return;
    const lead = unwrapLead(row);
    if (!lead) return;
    setBusyId(row.id);
    try {
      const result = await generateReply(
        { lead, responseType: row.response_type, responseContent: row.content, serviceName: services[0]?.name ?? 'our service', language: 'en', tone: 'professional' },
        workspace.id,
        lead.id,
        row.id,
      );
      setReplyDrafts((prev) => ({ ...prev, [row.id]: result.content }));
      const { error: err } = await supabase.from('customer_responses').update({ suggested_reply: result.content }).eq('id', row.id).eq('workspace_id', workspace.id);
      if (err) throw err;
      toast(result.method === 'ai' ? 'AI reply suggestion ready. Review it before use.' : 'Template reply suggestion ready. Review it before use.', 'info');
      if (result.notice) toast(result.notice, 'error');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const saveSuggestion = async (row: ResponseRow) => {
    if (!workspace) return;
    try {
      const text = (replyDrafts[row.id] ?? '').trim();
      const { error: err } = await supabase.from('customer_responses').update({ suggested_reply: text }).eq('id', row.id).eq('workspace_id', workspace.id);
      if (err) throw err;
      toast('Reply suggestion saved.');
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const toApproval = async (row: ResponseRow) => {
    if (!workspace) return;
    const lead = unwrapLead(row);
    const text = (replyDrafts[row.id] ?? '').trim();
    if (!lead || !text) {
      toast('Write or generate a reply first.', 'error');
      return;
    }
    setBusyId(row.id);
    try {
      const channel = pickChannel(lead);
      const { data, error: err } = await supabase
        .from('outreach_messages')
        .insert({
          workspace_id: workspace.id,
          lead_id: lead.id,
          channel,
          language: 'en',
          tone: 'professional',
          subject: channel === 'email' ? `Re: your message — ${lead.business_name}` : '',
          body: text,
          status: 'pending_approval',
          generated_by: 'manual',
        })
        .select('id')
        .single();
      if (err) throw err;
      await logAudit(workspace.id, 'response.reply_submitted', 'message', (data as { id: string }).id, { response_id: row.id, channel });
      await logClientActivity(workspace.id, lead.id, 'response', 'Reply suggestion submitted for approval.');
      toast(`Reply added to the Approval Center as a ${CHANNEL_LABELS[channel]} message. Nothing is sent automatically.`);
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
        title="Customer Responses"
        subtitle="Record replies, see the automatic status change and prepare approved follow-up replies."
        actions={<button type="button" className="btn btn-ghost" onClick={() => void load()}><RefreshCw size={16} /> Refresh</button>}
      />

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <section className="card">
        <div className="card-head">
          <h2>Record a customer response</h2>
          <Badge tone="info">No automatic replies</Badge>
        </div>
        <p className="muted small">
          Positive → Interested · Negative → Not interested · More info → Response received · Meeting request or purchase interest → Negotiation. Any real reply cancels pending follow-ups.
        </p>
        <form onSubmit={addResponse} noValidate>
          <div className="form-grid">
            <Field label="Lead *" htmlFor="resp-lead">
              <select id="resp-lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
                <option value="">Choose a lead…</option>
                {leads.map((l) => (
                  <option key={l.id} value={l.id}>{l.business_name}</option>
                ))}
              </select>
            </Field>
            <Field label="Response type *" htmlFor="resp-type">
              <select id="resp-type" value={type} onChange={(e) => setType(e.target.value as ResponseType)}>
                {RESPONSE_TYPES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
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

      {loading ? (
        <Spinner label="Loading responses…" />
      ) : responses.length === 0 ? (
        <EmptyState icon={<MessageSquareReply size={22} />} title="No responses yet" body="When a prospect replies, record the response above to update the lead and prepare a reply." />
      ) : (
        <div className="list-cards">
          {responses.map((row) => {
            const lead = unwrapLead(row);
            const draft = replyDrafts[row.id] ?? '';
            const busyRow = busyId === row.id;
            return (
              <article key={row.id} className="card item-card">
                <div className="item-head">
                  <div>
                    <h3>{lead ? <Link to={`/leads/${lead.id}`} className="lead-name">{lead.business_name}</Link> : 'Unknown prospect'}</h3>
                    <div className="row gap wrap">
                      <Badge tone={TONE_BY_TYPE[row.response_type]}>{RESPONSE_LABELS[row.response_type]}</Badge>
                      <span className="muted small">{formatDateTime(row.received_at)}</span>
                    </div>
                  </div>
                </div>
                {row.content ? <p className="pre-line">{row.content}</p> : <p className="muted small">No message content recorded.</p>}
                <div className="reply-box">
                  <div className="card-head">
                    <h3>Suggested reply</h3>
                    <span className="muted small">Requires your approval before sending</span>
                  </div>
                  <textarea rows={5} dir="auto" aria-label="Suggested reply" value={draft} onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [row.id]: e.target.value }))} placeholder="Generate a suggested reply, then review and edit it." />
                  <div className="row gap wrap">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void suggest(row)} disabled={busyRow}>
                      {busyRow ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {busyRow ? 'Drafting…' : 'Suggest reply'}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void saveSuggestion(row)} disabled={busyRow || !draft.trim()}>Save suggestion</button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={!draft.trim()}
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(draft);
                          toast('Reply copied.');
                        } catch {
                          toast('Could not copy automatically.', 'error');
                        }
                      }}
                    >
                      <Copy size={14} /> Copy
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => void toApproval(row)} disabled={busyRow || !draft.trim()}>
                      <ShieldCheck size={14} /> Send to Approval Center
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
