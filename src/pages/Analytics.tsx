import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, RefreshCw, TrendingUp } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/validation';
import { formatDate } from '../lib/format';
import { RESPONSE_LABELS, type LeadStatus, type ResponseType } from '../lib/types';
import { Notice, PageHeader, Spinner, StatCard } from '../components/ui';

interface LeadRow {
  id: string;
  status: LeadStatus;
  created_at: string;
  updated_at: string;
}
interface MsgRow {
  id: string;
  status: string;
  created_at: string;
  approved_at: string | null;
  sent_at: string | null;
}
interface RespRow {
  id: string;
  response_type: ResponseType;
  created_at: string;
}

const RANGES = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last 12 months' },
  { value: 'all', label: 'All time' },
];

const QUALIFIED: LeadStatus[] = [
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

function startOfDay(d: Date): Date {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  return c;
}

function bucketKey(date: Date, mode: 'day' | 'week' | 'month'): string {
  if (mode === 'month') return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  const d = startOfDay(date);
  if (mode === 'week') {
    const day = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - day);
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function bucketLabel(key: string, mode: 'day' | 'week' | 'month'): string {
  if (mode === 'month') {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
  }
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function Analytics() {
  const { workspace } = useAuth();
  const [range, setRange] = useState('30');
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [messages, setMessages] = useState<MsgRow[]>([]);
  const [responses, setResponses] = useState<RespRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!workspace) return;
    setError('');
    try {
      const [leadsRes, msgRes, respRes] = await Promise.all([
        supabase.from('leads').select('id, status, created_at, updated_at').eq('workspace_id', workspace.id),
        supabase.from('outreach_messages').select('id, status, created_at, approved_at, sent_at').eq('workspace_id', workspace.id),
        supabase.from('customer_responses').select('id, response_type, created_at').eq('workspace_id', workspace.id),
      ]);
      if (leadsRes.error) throw leadsRes.error;
      setLeads((leadsRes.data as unknown as LeadRow[]) ?? []);
      setMessages((msgRes.data as unknown as MsgRow[]) ?? []);
      setResponses((respRes.data as unknown as RespRow[]) ?? []);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [workspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const since = useMemo(() => {
    if (range === 'all') return null;
    const d = new Date();
    d.setDate(d.getDate() - Number(range));
    d.setHours(0, 0, 0, 0);
    return d;
  }, [range]);

  const inRange = useCallback(
    (iso: string | null) => {
      if (!iso) return false;
      if (!since) return true;
      return new Date(iso).getTime() >= since.getTime();
    },
    [since],
  );

  const stats = useMemo(() => {
    const periodLeads = leads.filter((l) => inRange(l.created_at));
    const discovered = periodLeads.length;
    const qualified = periodLeads.filter((l) => QUALIFIED.includes(l.status)).length;
    const converted = periodLeads.filter((l) => l.status === 'converted').length;
    const interested = periodLeads.filter((l) => ['interested', 'negotiation', 'converted'].includes(l.status)).length;
    const approved = messages.filter((m) => inRange(m.approved_at)).length;
    const sent = messages.filter((m) => inRange(m.sent_at)).length;
    const responsesCount = responses.filter((r) => inRange(r.created_at)).length;
    const conversionRate = discovered > 0 ? (converted / discovered) * 100 : 0;
    return { discovered, qualified, converted, interested, approved, sent, responsesCount, conversionRate };
  }, [leads, messages, responses, inRange]);

  const series = useMemo(() => {
    const mode: 'day' | 'week' | 'month' = range === '7' || range === '30' ? 'day' : range === '90' ? 'week' : 'month';
    const map = new Map<string, { leads: number; sent: number; responses: number }>();
    const add = (iso: string | null, field: 'leads' | 'sent' | 'responses') => {
      if (!iso || !inRange(iso)) return;
      const key = bucketKey(new Date(iso), mode);
      const row = map.get(key) ?? { leads: 0, sent: 0, responses: 0 };
      row[field] += 1;
      map.set(key, row);
    };
    leads.forEach((l) => add(l.created_at, 'leads'));
    messages.forEach((m) => add(m.sent_at, 'sent'));
    responses.forEach((r) => add(r.created_at, 'responses'));
    if (mode !== 'month' || map.size > 0) {
      const end = new Date();
      const start = since ?? (() => {
        let earliest = end;
        leads.forEach((l) => {
          const t = new Date(l.created_at);
          if (t < earliest) earliest = t;
        });
        const d = new Date();
        d.setMonth(d.getMonth() - 5);
        return earliest < d ? earliest : d;
      })();
      if (mode === 'month') {
        const cur = new Date(start.getFullYear(), start.getMonth(), 1);
        const last = new Date(end.getFullYear(), end.getMonth(), 1);
        while (cur <= last) {
          const key = bucketKey(cur, mode);
          if (!map.has(key)) map.set(key, { leads: 0, sent: 0, responses: 0 });
          cur.setMonth(cur.getMonth() + 1);
        }
      } else {
        const cur = new Date(startOfDay(start));
        const last = startOfDay(end);
        if (mode === 'week') cur.setDate(cur.getDate() - ((cur.getDay() + 6) % 7));
        while (cur <= last) {
          const key = bucketKey(cur, mode);
          if (!map.has(key)) map.set(key, { leads: 0, sent: 0, responses: 0 });
          cur.setDate(cur.getDate() + (mode === 'week' ? 7 : 1));
        }
      }
    }
    return {
      mode,
      data: Array.from(map.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => ({ key, label: bucketLabel(key, mode), ...value })),
    };
  }, [leads, messages, responses, range, since, inRange]);

  const pipeline = useMemo(() => {
    const stages: { label: string; statuses: LeadStatus[]; color: string }[] = [
      { label: 'New / Analyzed', statuses: ['new', 'analyzed'], color: '#4F8CFF' },
      { label: 'Qualified', statuses: ['qualified', 'offer_prepared'], color: '#6366F1' },
      { label: 'Awaiting approval / Approved', statuses: ['awaiting_approval', 'approved'], color: '#F59E0B' },
      { label: 'Contacted / Replied', statuses: ['contacted', 'response_received'], color: '#8B5CF6' },
      { label: 'Interested / Negotiation', statuses: ['interested', 'negotiation'], color: '#A855F7' },
      { label: 'Converted', statuses: ['converted'], color: '#22C55E' },
      { label: 'Not interested / Archived', statuses: ['not_interested', 'archived'], color: '#64748B' },
    ];
    const periodLeads = leads.filter((l) => inRange(l.created_at));
    return stages.map((s) => ({ ...s, count: periodLeads.filter((l) => s.statuses.includes(l.status)).length }));
  }, [leads, inRange]);

  const responseBreakdown = useMemo(() => {
    const period = responses.filter((r) => inRange(r.created_at));
    const map = new Map<ResponseType, number>();
    period.forEach((r) => map.set(r.response_type, (map.get(r.response_type) ?? 0) + 1));
    return Array.from(map.entries()).map(([type, count]) => ({ label: RESPONSE_LABELS[type], count }));
  }, [responses, inRange]);

  const maxSeries = Math.max(1, ...series.data.map((d) => Math.max(d.leads, d.sent, d.responses)));
  const maxPipeline = Math.max(1, ...pipeline.map((p) => p.count));
  const maxResponses = Math.max(1, ...responseBreakdown.map((r) => r.count));
  const rangeLabel = RANGES.find((r) => r.value === range)?.label ?? '';

  return (
    <div className="page">
      <PageHeader
        title="Analytics"
        subtitle="Real numbers from your workspace records. Nothing is estimated or filled in."
        actions={
          <>
            <label className="inline-select">
              <span>Period</span>
              <select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Date range">
                {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
            </label>
            <button type="button" className="btn btn-ghost" onClick={() => void load()}><RefreshCw size={16} /> Refresh</button>
          </>
        }
      />

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <div className="analytics-range-note muted small">
        {rangeLabel}{since ? ` · from ${formatDate(since.toISOString())}` : ' · all recorded activity'}
      </div>

      {loading ? (
        <Spinner label="Calculating statistics…" />
      ) : (
        <>
          <section className="stats-grid stats-grid-4">
            <StatCard label="Leads discovered" value={stats.discovered} tone="primary" hint="Created in period" />
            <StatCard label="Leads qualified" value={stats.qualified} tone="violet" hint="Current stage among leads created in period" />
            <StatCard label="Messages approved" value={stats.approved} tone="warning" hint="Approved in period" />
            <StatCard label="Messages sent" value={stats.sent} tone="primary" hint="Confirmed sent in period" />
            <StatCard label="Responses received" value={stats.responsesCount} tone="violet" hint="Recorded in period" />
            <StatCard label="Interested prospects" value={stats.interested} tone="success" hint="Interested, negotiation or converted" />
            <StatCard label="Converted customers" value={stats.converted} tone="success" hint="Leads created in period now converted" />
            <StatCard label="Conversion rate" value={`${stats.conversionRate.toFixed(1)}%`} tone="warning" hint="Converted ÷ leads discovered" />
          </section>

          <div className="grid-2">
            <section className="card">
              <div className="card-head">
                <h2>Activity over time</h2>
                <span className="muted small">Grouped by {series.mode}</span>
              </div>
              {series.data.length === 0 ? (
                <p className="muted small">No activity in this period.</p>
              ) : (
                <>
                  <div className="chart-legend">
                    <span><i style={{ background: '#4F8CFF' }} /> New leads</span>
                    <span><i style={{ background: '#22C55E' }} /> Sent</span>
                    <span><i style={{ background: '#F59E0B' }} /> Responses</span>
                  </div>
                  <div className="column-chart" role="img" aria-label="Activity over time chart">
                    {series.data.map((d) => (
                      <div className="column-group" key={d.key}>
                        <div className="columns">
                          <div className="col" style={{ height: `${(d.leads / maxSeries) * 100}%`, background: '#4F8CFF' }} title={`${d.label}: ${d.leads} leads`} />
                          <div className="col" style={{ height: `${(d.sent / maxSeries) * 100}%`, background: '#22C55E' }} title={`${d.label}: ${d.sent} sent`} />
                          <div className="col" style={{ height: `${(d.responses / maxSeries) * 100}%`, background: '#F59E0B' }} title={`${d.label}: ${d.responses} responses`} />
                        </div>
                        <span className="col-label">{d.label}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>

            <section className="card">
              <div className="card-head">
                <h2>Pipeline distribution</h2>
                <span className="muted small">Current stage of leads created in period</span>
              </div>
              <div className="bar-list">
                {pipeline.map((p) => (
                  <div className="bar-row" key={p.label}>
                    <span className="bar-label">{p.label}</span>
                    <div className="bar-track"><div className="bar-fill" style={{ width: `${(p.count / maxPipeline) * 100}%`, background: p.color }} /></div>
                    <span className="bar-value">{p.count}</span>
                  </div>
                ))}
              </div>
              <p className="muted small"><TrendingUp size={13} /> Conversion rate = converted leads ÷ leads discovered in the selected period.</p>
            </section>
          </div>

          <section className="card">
            <div className="card-head">
              <h2>Responses by type</h2>
              <span className="muted small">{responseBreakdown.reduce((s, r) => s + r.count, 0)} responses in period</span>
            </div>
            {responseBreakdown.length === 0 ? (
              <p className="muted small"><BarChart3 size={14} /> No responses recorded in this period.</p>
            ) : (
              <div className="bar-list">
                {responseBreakdown.map((r) => (
                  <div className="bar-row" key={r.label}>
                    <span className="bar-label">{r.label}</span>
                    <div className="bar-track"><div className="bar-fill" style={{ width: `${(r.count / maxResponses) * 100}%`, background: '#8B5CF6' }} /></div>
                    <span className="bar-value">{r.count}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <p className="muted small foot-note">
            “Qualified”, “interested” and “converted” use each lead's current stage. Messages approved and sent use their approval and send timestamps. Times use your browser time zone.
          </p>
        </>
      )}
    </div>
  );
}
