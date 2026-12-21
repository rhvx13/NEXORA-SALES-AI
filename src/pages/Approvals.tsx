import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Pencil,
  Save,
  Copy,
  ExternalLink,
  Send,
  Inbox,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { errorMessage, validateMessageInput } from '../lib/validation';
import { formatDate, formatDateTime } from '../lib/format';
import { logAudit, logClientActivity } from '../lib/audit';
import {
  CHANNEL_LABELS,
  MESSAGE_CHANNELS,
  MESSAGE_STATUS_LABELS,
  MESSAGE_STATUS_TONE,
  type Approval,
  type MessageChannel,
  type OutreachMessage,
} from '../lib/types';
import { Badge, EmptyState, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui';

type LeadJoin = {
  id: string;
  business_name: string;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  instagram_url: string | null;
  facebook_url: string | null;
};

type RawMessage = OutreachMessage & {
  lead?: LeadJoin | LeadJoin[] | null;
  approvals?: Approval | Approval[] | null;
  approval?: Approval | Approval[] | null;
};

const FILTERS = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'draft', label: 'Drafts' },
  { id: 'sent', label: 'Sent' },
  { id: 'all', label: 'All' },
] as const;

type FilterId = (typeof FILTERS)[number]['id'];

function unwrap<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function channelUrl(lead: LeadJoin | null, channel: MessageChannel, subject: string): string | null {
  if (!lead) return null;
  if (channel === 'email') {
    if (!lead.email) return null;
    return `mailto:${lead.email}?subject=${encodeURIComponent(subject || 'Proposal')}`;
  }
  if (channel === 'whatsapp') {
    const raw = lead.whatsapp || lead.phone;
    if (!raw) return null;
    const digits = raw.replace(/[^\d]/g, '');
    return digits ? `https://wa.me/${digits}` : null;
  }
  if (channel === 'instagram') return lead.instagram_url || 'https://www.instagram.com/';
  if (channel === 'facebook') return lead.facebook_url || 'https://www.facebook.com/';
  return null;
}

export default function Approvals() {
  const { workspace, user } = useAuth();
  const { toast } = useToast();
  const [messages, setMessages] = useState<RawMessage[]>([]);
  const [filter, setFilter] = useState<FilterId>('pending');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmSend, setConfirmSend] = useState<RawMessage | null>(null);
  const [editTarget, setEditTarget] = useState<RawMessage | null>(null);
  const [editSubject, setEditSubject] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editChannel, setEditChannel] = useState<MessageChannel>('email');
  const [editDate, setEditDate] = useState('');

  const load = useCallback(async () => {
    if (!workspace) return;
    setError('');
    const { data, error: err } = await supabase
      .from('outreach_messages')
      .select('*, lead:leads(id, business_name, email, phone, whatsapp, instagram_url, facebook_url), approval:approvals(*)')
      .eq('workspace_id', workspace.id)
      .order('created_at', { ascending: false });
    if (err) setError(errorMessage(err));
    setMessages((data as unknown as RawMessage[]) ?? []);
    setLoading(false);
  }, [workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const normalized = useMemo(
    () =>
      messages.map((m) => ({
        ...m,
        leadObj: unwrap(m.lead),
        approvalObj: unwrap(m.approval),
      })),
    [messages],
  );

  const counts = useMemo(() => {
    const c: Record<string, number> = { pending: 0, approved: 0, rejected: 0, draft: 0, sent: 0, all: normalized.length };
    normalized.forEach((m) => {
      if (m.status === 'pending_approval') c.pending += 1;
      else if (m.status === 'approved') c.approved += 1;
      else if (m.status === 'rejected') c.rejected += 1;
      else if (m.status === 'draft') c.draft += 1;
      else if (m.status === 'sent' || m.status === 'manual_sent') c.sent += 1;
    });
    return c;
  }, [normalized]);

  const filtered = useMemo(() => {
    if (filter === 'all') return normalized;
    if (filter === 'pending') return normalized.filter((m) => m.status === 'pending_approval');
    if (filter === 'approved') return normalized.filter((m) => m.status === 'approved');
    if (filter === 'rejected') return normalized.filter((m) => m.status === 'rejected');
    if (filter === 'draft') return normalized.filter((m) => m.status === 'draft');
    return normalized.filter((m) => m.status === 'sent' || m.status === 'manual_sent');
  }, [normalized, filter]);

  const setApproval = async (m: RawMessage & { approvalObj: Approval | null }, status: 'approved' | 'rejected' | 'draft') => {
    if (!workspace || !user) return;
    setBusyId(m.id);
    try {
      if (!m.approvalObj) {
        const { error: insertErr } = await supabase.from('approvals').insert({ workspace_id: workspace.id, message_id: m.id, status });
        if (insertErr) throw insertErr;
      } else {
        const { error: err } = await supabase
          .from('approvals')
          .update({ status, reviewed_by: user.id, reviewed_at: new Date().toISOString() })
          .eq('id', m.approvalObj.id)
          .eq('workspace_id', workspace.id);
        if (err) throw err;
      }
      const label = status === 'approved' ? 'approved' : status === 'rejected' ? 'rejected' : 'saved as draft';
      await logAudit(workspace.id, `message.${status}`, 'message', m.id, { lead_id: m.lead_id, channel: m.channel });
      await logClientActivity(workspace.id, m.lead_id, 'approval', `Outreach message ${label} by user.`);
      toast(
        status === 'approved'
          ? 'Message approved. It is ready for manual sending.'
          : status === 'rejected'
            ? 'Message rejected. It will not be sent.'
            : 'Message moved to drafts.',
      );
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openEdit = (m: RawMessage) => {
    setEditTarget(m);
    setEditSubject(m.subject);
    setEditBody(m.body);
    setEditChannel(m.channel);
    setEditDate(m.proposed_send_date ?? '');
  };

  const saveEdit = async () => {
    if (!editTarget || !workspace) return;
    const validation = validateMessageInput({ body: editBody, channel: editChannel, language: editTarget.language, tone: editTarget.tone });
    if (Object.keys(validation).length > 0) {
      toast(Object.values(validation)[0], 'error');
      return;
    }
    setBusyId(editTarget.id);
    try {
      const { error: err } = await supabase
        .from('outreach_messages')
        .update({
          subject: editChannel === 'email' ? editSubject.trim() : '',
          body: editBody.trim(),
          channel: editChannel,
          proposed_send_date: editDate || null,
        })
        .eq('id', editTarget.id)
        .eq('workspace_id', workspace.id);
      if (err) throw err;
      await logAudit(workspace.id, 'message.edited', 'message', editTarget.id, { from_status: editTarget.status });
      const needsReapproval = ['approved', 'sent', 'manual_sent'].includes(editTarget.status);
      toast(needsReapproval ? 'Message edited. It needs approval again before sending.' : 'Message updated.');
      setEditTarget(null);
      await load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const markAsSent = async () => {
    if (!confirmSend || !workspace || !user) return;
    setBusyId(confirmSend.id);
    try {
      const { error: err } = await supabase
        .from('outreach_messages')
        .update({
          status: 'manual_sent',
          sent_at: new Date().toISOString(),
          sent_by: user.id,
          send_notes: 'Marked as manually sent by the user after approval.',
        })
        .eq('id', confirmSend.id)
        .eq('workspace_id', workspace.id)
        .eq('status', 'approved');
      if (err) throw err;
      const early = ['new', 'analyzed', 'qualified', 'offer_prepared', 'awaiting_approval', 'approved'];
      if (early.includes(confirmSend.status)) {
        await supabase.from('leads').update({ status: 'contacted' }).eq('id', confirmSend.lead_id).eq('workspace_id', workspace.id).in('status', early);
      }
      await logAudit(workspace.id, 'message.manually_sent', 'message', confirmSend.id, { lead_id: confirmSend.lead_id, channel: confirmSend.channel });
      await logClientActivity(workspace.id, confirmSend.lead_id, 'sent', `Message marked as manually sent (${CHANNEL_LABELS[confirmSend.channel]}).`);
      toast('Message recorded as manually sent.');
      setConfirmSend(null);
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
        title="Approval Center"
        subtitle="Every proposed message waits here. Nothing is sent without your explicit approval."
        actions={
          <button type="button" className="btn btn-ghost" onClick={() => void load()}>
            <RefreshCw size={16} /> Refresh
          </button>
        }
      />

      <Notice tone="info">
        <strong>No external sending integration is configured.</strong> After you approve a message, copy it, open the channel (email, WhatsApp, Instagram or Facebook), send it yourself, then click <em>Mark as manually sent</em>. The app records a send only after you confirm it.
      </Notice>

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <div className="pill-tabs" role="tablist" aria-label="Approval filters">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={`pill-tab ${filter === f.id ? 'pill-tab-active' : ''}`} onClick={() => setFilter(f.id)}>
            {f.label} <span className="tab-count">{counts[f.id] ?? 0}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <Spinner label="Loading approval queue…" />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<ShieldCheck size={22} />}
          title={filter === 'pending' ? 'No messages waiting for approval' : 'No messages in this view'}
          body="Generate a message from a lead profile and submit it for approval. Drafts and approved messages are listed in their own tabs."
          action={<Link to="/leads" className="btn btn-secondary">Open leads</Link>}
        />
      ) : (
        <div className="approval-list">
          {filtered.map((m) => {
            const lead = m.leadObj;
            const href = channelUrl(lead, m.channel, m.subject);
            const busy = busyId === m.id;
            return (
              <article key={m.id} className="card approval-card">
                <div className="approval-head">
                  <div>
                    <h2>
                      {lead ? (
                        <Link to={`/leads/${lead.id}`} className="lead-name">{lead.business_name}</Link>
                      ) : (
                        'Unknown prospect'
                      )}
                    </h2>
                    <div className="row gap wrap">
                      <Badge tone="info">{CHANNEL_LABELS[m.channel]}</Badge>
                      <Badge tone={MESSAGE_STATUS_TONE[m.status]}>{MESSAGE_STATUS_LABELS[m.status]}</Badge>
                      <Badge tone={m.generated_by === 'ai' ? 'violet' : 'neutral'}>{m.generated_by === 'ai' ? 'AI draft' : m.generated_by === 'template' ? 'Template draft' : 'Manual'}</Badge>
                      <span className="muted small">Generated {formatDateTime(m.generated_at)}</span>
                      <span className="muted small">Proposed send: {m.proposed_send_date ? formatDate(m.proposed_send_date) : 'not set'}</span>
                    </div>
                  </div>
                  <div className="approval-status">
                    {m.approvalObj?.reviewed_at ? <span className="muted small">Reviewed {formatDateTime(m.approvalObj.reviewed_at)}</span> : null}
                    {m.approved_at ? <span className="muted small">Approved {formatDateTime(m.approved_at)}</span> : null}
                    {m.sent_at ? <span className="muted small">Sent {formatDateTime(m.sent_at)}</span> : null}
                  </div>
                </div>

                {m.subject ? <h3 className="msg-subject" dir="auto">{m.subject}</h3> : null}
                <p className="msg-body pre-line" dir="auto">{m.body}</p>

                {m.status === 'pending_approval' ? (
                  <div className="row gap wrap approval-actions">
                    <button type="button" className="btn btn-primary" onClick={() => void setApproval(m, 'approved')} disabled={busy}>
                      <CheckCircle2 size={16} /> Approve
                    </button>
                    <button type="button" className="btn btn-danger-soft" onClick={() => void setApproval(m, 'rejected')} disabled={busy}>
                      <XCircle size={16} /> Reject
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => openEdit(m)} disabled={busy}>
                      <Pencil size={15} /> Edit
                    </button>
                    <button type="button" className="btn btn-ghost" onClick={() => void setApproval(m, 'draft')} disabled={busy}>
                      <Save size={15} /> Save as draft
                    </button>
                  </div>
                ) : null}

                {m.status === 'draft' ? (
                  <div className="row gap wrap approval-actions">
                    <button type="button" className="btn btn-primary" onClick={() => openEdit(m)} disabled={busy}>
                      <Pencil size={15} /> Edit draft
                    </button>
                    <span className="muted small">Edit the draft and save it as pending approval to send it to the queue.</span>
                  </div>
                ) : null}

                {m.status === 'rejected' ? (
                  <div className="row gap wrap approval-actions">
                    <button type="button" className="btn btn-secondary" onClick={() => openEdit(m)} disabled={busy}>
                      <Pencil size={15} /> Edit and resubmit
                    </button>
                  </div>
                ) : null}

                {['approved', 'sent', 'manual_sent'].includes(m.status) ? (
                  <div className="send-box">
                    <div className="card-head">
                      <h3>{m.status === 'approved' ? 'Approved — ready to send manually' : 'Sending confirmed'}</h3>
                      {m.status === 'approved' ? <Badge tone="primary">Awaiting manual send</Badge> : <Badge tone="success">Sent {formatDateTime(m.sent_at)}</Badge>}
                    </div>
                    {m.status === 'approved' ? (
                      <>
                        <p className="muted small">
                          {href
                            ? 'Copy the message, open the channel, send it yourself, then confirm below.'
                            : 'No public contact detail is stored for this channel. You can still copy the message and send it through another channel you already use.'}
                        </p>
                        <div className="row gap wrap">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(m.body);
                                toast('Message copied.');
                              } catch {
                                toast('Could not copy automatically. Select the text and copy it.', 'error');
                              }
                            }}
                          >
                            <Copy size={15} /> Copy message
                          </button>
                          {href ? (
                            <a href={href} target="_blank" rel="noreferrer noopener" className="btn btn-secondary btn-sm">
                              <ExternalLink size={15} /> Open {CHANNEL_LABELS[m.channel]}
                            </a>
                          ) : null}
                          <button type="button" className="btn btn-primary btn-sm" onClick={() => setConfirmSend(m)} disabled={busy}>
                            <Send size={15} /> Mark as manually sent
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(m)} disabled={busy}>
                            <Pencil size={15} /> Edit
                          </button>
                        </div>
                      </>
                    ) : (
                      <p className="muted small">Marked as sent by the user{m.send_notes ? ` · ${m.send_notes}` : ''}. No automatic sending happened.</p>
                    )}
                  </div>
                ) : null}

                {m.status === 'pending_approval' || m.status === 'draft' ? (
                  <div className="row gap wrap">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(m.body);
                          toast('Message copied.');
                        } catch {
                          toast('Could not copy automatically.', 'error');
                        }
                      }}
                    >
                      <Copy size={14} /> Copy
                    </button>
                    {lead ? (
                      <Link to={`/leads/${lead.id}`} className="btn btn-ghost btn-sm">
                        Open lead profile
                      </Link>
                    ) : null}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}

      {confirmSend ? (
        <Modal
          open={Boolean(confirmSend)}
          title="Confirm manual sending"
          onClose={() => setConfirmSend(null)}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirmSend(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={() => void markAsSent()} disabled={busyId === confirmSend.id}>
                {busyId === confirmSend.id ? 'Recording…' : 'Yes, I sent it manually'}
              </button>
            </>
          }
        >
          <div className="confirm-body">
            <AlertTriangle size={22} />
            <p>
              Confirm that <strong>you already sent</strong> this {CHANNEL_LABELS[confirmSend.channel]} message to{' '}
              <strong>{unwrap(confirmSend.lead)?.business_name ?? 'the prospect'}</strong> outside the app. The app will record the sending date and move the lead to Contacted. It will not send anything by itself.
            </p>
          </div>
        </Modal>
      ) : null}

      {editTarget ? (
        <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && setEditTarget(null)}>
          <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label="Edit message">
            <div className="modal-head">
              <h2>Edit message</h2>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => setEditTarget(null)}><XCircle size={18} /></button>
            </div>
            <div className="modal-body">
              {['approved', 'sent', 'manual_sent'].includes(editTarget.status) ? (
                <Notice tone="warning">This message was already approved or sent. Saving content changes sends it back to pending approval and clears the approval.</Notice>
              ) : null}
              <div className="form-grid">
                <Field label="Channel" htmlFor="ap-channel">
                  <select id="ap-channel" value={editChannel} onChange={(e) => setEditChannel(e.target.value as MessageChannel)}>
                    {MESSAGE_CHANNELS.map((c) => (
                      <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Proposed sending date" htmlFor="ap-date">
                  <input id="ap-date" type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} />
                </Field>
                {editChannel === 'email' ? (
                  <Field label="Subject" htmlFor="ap-subject" className="span-2">
                    <input id="ap-subject" type="text" dir="auto" value={editSubject} onChange={(e) => setEditSubject(e.target.value)} />
                  </Field>
                ) : null}
                <Field label="Message body" htmlFor="ap-body" className="span-2">
                  <textarea id="ap-body" rows={10} dir="auto" value={editBody} onChange={(e) => setEditBody(e.target.value)} />
                </Field>
              </div>
              {editTarget.status === 'draft' || editTarget.status === 'rejected' ? (
                <Notice tone="info">Saving this message puts it back in the pending approval queue.</Notice>
              ) : null}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setEditTarget(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={() => void saveEdit()} disabled={busyId === editTarget.id}>
                {busyId === editTarget.id ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {filtered.length === 0 && !loading ? (
        <div className="center-inline"><Inbox size={16} /> <span className="muted small">The queue is empty.</span></div>
      ) : null}
    </div>
  );
}
