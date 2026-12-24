import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Users,
  UserPlus,
  Sparkles,
  Send,
  Hourglass,
  ThumbsUp,
  BadgeCheck,
  XCircle,
  ShieldCheck,
  CalendarClock,
  Radar,
  Activity,
  ArrowRight,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/validation';
import { fetchAiStatus, type AiStatus } from '../lib/ai';
import { relativeTime } from '../lib/format';
import { LEAD_STATUS_LABELS, type LeadActivity, type LeadStatus } from '../lib/types';
import { Badge, EmptyState, Notice, PageHeader, StatCard } from '../components/ui';

interface LeadLite {
  id: string;
  business_name: string;
  status: LeadStatus;
  created_at: string;
  city: string;
  category: string;
  quality_score: number;
}
interface MessageLite {
  id: string;
  lead_id: string;
  status: string;
  channel: string;
  created_at: string;
  approved_at: string | null;
  sent_at: string | null;
}
interface FollowUpLite {
  id: string;
  due_date: string;
  status: string;
}
interface ResponseLite {
  lead_id: string;
  response_type: string;
  created_at: string;
}

const QUALIFIED_PLUS: LeadStatus[] = [
  'qualified',
  'offer_prepared',
  'awaiting_approval',
  'approved',
  'contacted',
  'response_received',
  'interested',
  'negotiation',
  'converted',
];

export default function Dashboard() {
  const { workspace, profile } = useAuth();
  const navigate = useNavigate();
  const [leads, setLeads] = useState<LeadLite[]>([]);
  const [messages, setMessages] = useState<MessageLite[]>([]);
  const [followUps, setFollowUps] = useState<FollowUpLite[]>([]);
  const [responses, setResponses] = useState<ResponseLite[]>([]);
  const [activities, setActivities] = useState<(LeadActivity & { lead?: { business_name: string } | null })[]>([]);
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!workspace) return;
    setError('');
    try {
      const [leadsRes, msgsRes, followRes, respRes, actRes, aiRes] = await Promise.all([
        supabase.from('leads').select('id, business_name, status, created_at, city, category, quality_score').eq('workspace_id', workspace.id),
        supabase.from('outreach_messages').select('id, lead_id, status, channel, created_at, approved_at, sent_at').eq('workspace_id', workspace.id),
        supabase.from('follow_ups').select('id, due_date, status').eq('workspace_id', workspace.id).eq('status', 'pending'),
        supabase.from('customer_responses').select('lead_id, response_type, created_at').eq('workspace_id', workspace.id),
        supabase
          .from('lead_activities')
          .select('*, lead:leads(business_name)')
          .eq('workspace_id', workspace.id)
          .order('created_at', { ascending: false })
          .limit(8),
        fetchAiStatus().catch(() => null),
      ]);
      if (leadsRes.error) throw leadsRes.error;
      setLeads((leadsRes.data as unknown as LeadLite[]) ?? []);
      setMessages((msgsRes.data as unknown as MessageLite[]) ?? []);
      setFollowUps((followRes.data as unknown as FollowUpLite[]) ?? []);
      setResponses((respRes.data as unknown as ResponseLite[]) ?? []);
      setActivities((actRes.data as unknown as (LeadActivity & { lead?: { business_name: string } | null })[]) ?? []);
      if (aiRes?.ok) setAiStatus(aiRes.data ?? null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    const now = Date.now();
    const sentLeadIds = new Set(messages.filter((m) => m.status === 'sent' || m.status === 'manual_sent').map((m) => m.lead_id));
    const respondedLeadIds = new Set(responses.map((r) => r.lead_id));
    const contactedStatuses: LeadStatus[] = ['contacted', 'response_received', 'interested', 'negotiation', 'converted'];
    const contactedLeadIds = new Set(leads.filter((l) => contactedStatuses.includes(l.status)).map((l) => l.id));
    sentLeadIds.forEach((id) => contactedLeadIds.add(id));

    const waiting = [...contactedLeadIds].filter((id) => !respondedLeadIds.has(id)).length;
    const converted = leads.filter((l) => l.status === 'converted').length;
    const qualified = leads.filter((l) => QUALIFIED_PLUS.includes(l.status)).length;
    const interested = leads.filter((l) => ['interested', 'negotiation'].includes(l.status)).length;
    const rejected = leads.filter((l) => l.status === 'not_interested').length;
    const pendingApprovals = messages.filter((m) => m.status === 'pending_approval').length;
    const dueFollowUps = followUps.filter((f) => new Date(f.due_date).getTime() <= now).length;
    const approved = messages.filter((m) => ['approved', 'sent', 'manual_sent'].includes(m.status)).length;
    const sent = messages.filter((m) => ['sent', 'manual_sent'].includes(m.status)).length;
    return {
      total: leads.length,
      newLeads: leads.filter((l) => l.status === 'new').length,
      qualified,
      contacted: contactedLeadIds.size,
      waiting,
      interested,
      converted,
      rejected,
      pendingApprovals,
      dueFollowUps,
      approved,
      sent,
      responses: responses.length,
      contactedLeadIds,
    };
  }, [leads, messages, followUps, responses]);

  const pipeline = useMemo(() => {
    const groups: { label: string; statuses: LeadStatus[]; color: string }[] = [
      { label: 'New', statuses: ['new', 'analyzed'], color: '#4F8CFF' },
      { label: 'Qualified', statuses: ['qualified', 'offer_prepared'], color: '#6366F1' },
      { label: 'Approval', statuses: ['awaiting_approval', 'approved'], color: '#F59E0B' },
      { label: 'Contacted', statuses: ['contacted', 'response_received'], color: '#8B5CF6' },
      { label: 'Negotiation', statuses: ['interested', 'negotiation'], color: '#A855F7' },
      { label: 'Converted', statuses: ['converted'], color: '#22C55E' },
      { label: 'Closed', statuses: ['not_interested', 'archived'], color: '#64748B' },
    ];
    return groups.map((g) => ({ ...g, count: leads.filter((l) => g.statuses.includes(l.status)).length }));
  }, [leads]);

  const outreach = useMemo(
    () => [
      { label: 'Generated', value: messages.length, color: '#4F8CFF' },
      { label: 'Approved', value: stats.approved, color: '#8B5CF6' },
      { label: 'Sent', value: stats.sent, color: '#22C55E' },
      { label: 'Responses', value: responses.length, color: '#F59E0B' },
    ],
    [messages.length, stats.approved, stats.sent, responses.length],
  );

  const firstName = (profile?.full_name || '').split(' ')[0] || 'there';
  const maxPipeline = Math.max(1, ...pipeline.map((p) => p.count));
  const maxOutreach = Math.max(1, ...outreach.map((p) => p.value));

  return (
    <div className="page">
      <PageHeader
        title={`Welcome back, ${firstName}`}
        subtitle="Your real pipeline, approvals and follow-ups at a glance."
        actions={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={loading}>
              <RefreshCw size={16} /> Refresh
            </button>
            <Link to="/discovery" className="btn btn-secondary">
              <Radar size={16} /> Discover leads
            </Link>
            <button type="button" className="btn btn-primary" onClick={() => navigate('/leads?new=1')}>
              <UserPlus size={16} /> Add lead
            </button>
          </>
        }
      />

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <section className="stats-grid" aria-label="Key numbers">
        <StatCard label="Total leads" value={stats.total} icon={<Users size={18} />} tone="primary" />
        <StatCard label="New leads" value={stats.newLeads} icon={<UserPlus size={18} />} tone="violet" />
        <StatCard label="Qualified leads" value={stats.qualified} icon={<Sparkles size={18} />} tone="primary" />
        <StatCard label="Contacted leads" value={stats.contacted} icon={<Send size={18} />} tone="violet" />
        <StatCard label="Waiting for response" value={stats.waiting} icon={<Hourglass size={18} />} tone="warning" />
        <StatCard label="Interested prospects" value={stats.interested} icon={<ThumbsUp size={18} />} tone="success" />
        <StatCard label="Converted customers" value={stats.converted} icon={<BadgeCheck size={18} />} tone="success" />
        <StatCard label="Rejected prospects" value={stats.rejected} icon={<XCircle size={18} />} tone="danger" />
        <StatCard label="Pending approvals" value={stats.pendingApprovals} icon={<ShieldCheck size={18} />} tone="warning" />
        <StatCard label="Follow-ups due" value={stats.dueFollowUps} icon={<CalendarClock size={18} />} tone="danger" />
      </section>

      <div className="grid-2">
        <section className="card">
          <div className="card-head">
            <h2>Sales pipeline overview</h2>
            <span className="muted small">All leads by stage</span>
          </div>
          <div className="bar-list">
            {pipeline.map((p) => (
              <div className="bar-row" key={p.label}>
                <span className="bar-label">{p.label}</span>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${(p.count / maxPipeline) * 100}%`, background: p.color }} />
                </div>
                <span className="bar-value">{p.count}</span>
              </div>
            ))}
          </div>
          <Link to="/leads" className="link-arrow">
            Open lead pipeline <ArrowRight size={14} />
          </Link>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Outreach performance</h2>
            <span className="muted small">Messages and replies</span>
          </div>
          <div className="bar-list">
            {outreach.map((p) => (
              <div className="bar-row" key={p.label}>
                <span className="bar-label">{p.label}</span>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${(p.value / maxOutreach) * 100}%`, background: p.color }} />
                </div>
                <span className="bar-value">{p.value}</span>
              </div>
            ))}
          </div>
          <Link to="/analytics" className="link-arrow">
            View full analytics <ArrowRight size={14} />
          </Link>
        </section>
      </div>

      <div className="grid-2">
        <section className="card">
          <div className="card-head">
            <h2>Recent activity</h2>
            <span className="muted small">Latest lead events</span>
          </div>
          {loading ? (
            <p className="muted">Loading activity…</p>
          ) : activities.length === 0 ? (
            <EmptyState
              icon={<Activity size={20} />}
              title="No activity yet"
              body="Add a lead or run a discovery search to start tracking activity."
            />
          ) : (
            <ul className="activity-list">
              {activities.map((a) => (
                <li key={a.id}>
                  <span className="activity-dot" />
                  <div>
                    <p>{a.description}</p>
                    <span className="muted small">
                      {relativeTime(a.created_at)}
                      {a.lead?.business_name ? ` · ${a.lead.business_name}` : ''}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="stack">
          <section className="card ai-status-card">
            <div className="card-head">
              <h2>AI activity status</h2>
              <Badge tone={aiStatus?.configured ? 'success' : 'warning'}>
                {aiStatus?.configured ? 'AI configured' : 'AI not configured'}
              </Badge>
            </div>
            {aiStatus ? (
              <>
                <p className="muted small">{aiStatus.message}</p>
                {aiStatus.configured ? (
                  <p className="muted small">
                    Models with fallback: {aiStatus.models.join(', ')}
                    {aiStatus.keys ? ` · Keys: ${aiStatus.keys}` : ''}
                  </p>
                ) : (
                  <Notice tone="warning">
                    AI drafts will use clearly labelled rule-based templates. Add the OpenRouter key in the Supabase dashboard to enable AI.
                  </Notice>
                )}
                <p className="muted small">
                  Free limits: {aiStatus.limits.perMinute} AI requests/min · {aiStatus.limits.perDay} default/day · {aiStatus.limits.discoveryPerHour} discovery searches/hour.
                </p>
              </>
            ) : (
              <p className="muted small">AI status is unavailable right now. Check the edge function deployment.</p>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Quick actions</h2>
            </div>
            <div className="quick-grid">
              <Link to="/discovery" className="quick-action">
                <Radar size={18} />
                <span>Find prospects</span>
              </Link>
              <button type="button" className="quick-action" onClick={() => navigate('/leads?new=1')}>
                <UserPlus size={18} />
                <span>Add a lead</span>
              </button>
              <Link to="/approvals" className="quick-action">
                <ShieldCheck size={18} />
                <span>Review approvals {stats.pendingApprovals > 0 ? `(${stats.pendingApprovals})` : ''}</span>
              </Link>
              <Link to="/followups" className="quick-action">
                <CalendarClock size={18} />
                <span>Follow-ups {stats.dueFollowUps > 0 ? `(${stats.dueFollowUps} due)` : ''}</span>
              </Link>
            </div>
          </section>
        </div>
      </div>

      {stats.pendingApprovals > 0 ? (
        <Notice tone="warning">
          <strong>{stats.pendingApprovals} message{stats.pendingApprovals > 1 ? 's' : ''} need your approval.</strong>{' '}
          No message is sent without your explicit approval. <Link to="/approvals">Open Approval Center</Link>
        </Notice>
      ) : null}

      <p className="muted small foot-note">
        Lead stages: {['new', 'qualified', 'contacted', 'interested', 'converted'].map((s) => LEAD_STATUS_LABELS[s as LeadStatus]).join(' → ')}. All numbers come from your workspace records.
      </p>
    </div>
  );
}
