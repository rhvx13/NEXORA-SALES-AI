import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  BellOff,
  CheckCheck,
  UserPlus,
  ShieldCheck,
  CalendarClock,
  MessageSquareReply,
  BadgeCheck,
  AlertTriangle,
  Info,
  Trash2,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/validation';
import { formatDateTime, relativeTime } from '../lib/format';
import type { AppNotification } from '../lib/types';
import { Badge, EmptyState, Notice, PageHeader, Spinner } from '../components/ui';

const TYPE_META: Record<string, { icon: typeof Bell; tone: 'info' | 'warning' | 'success' | 'danger' | 'violet' | 'neutral'; label: string }> = {
  new_lead: { icon: UserPlus, tone: 'info', label: 'New lead' },
  pending_approval: { icon: ShieldCheck, tone: 'warning', label: 'Approval' },
  follow_up_due: { icon: CalendarClock, tone: 'danger', label: 'Follow-up' },
  customer_response: { icon: MessageSquareReply, tone: 'violet', label: 'Response' },
  converted: { icon: BadgeCheck, tone: 'success', label: 'Converted' },
  system_error: { icon: AlertTriangle, tone: 'danger', label: 'System' },
  info: { icon: Info, tone: 'neutral', label: 'Info' },
};

function entityLink(n: AppNotification): string | null {
  if (!n.entity_id) return null;
  if (n.entity_type === 'lead') return `/leads/${n.entity_id}`;
  if (n.entity_type === 'message') return '/approvals';
  if (n.entity_type === 'follow_up') return '/followups';
  if (n.entity_type === 'response') return '/responses';
  return null;
}

export default function Notifications() {
  const { workspace } = useAuth();
  const { toast } = useToast();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!workspace) return;
    setError('');
    try {
      if (workspace) await supabase.rpc('refresh_due_notifications', { p_workspace: workspace.id });
      const { data, error: err } = await supabase
        .from('notifications')
        .select('*')
        .eq('workspace_id', workspace.id)
        .order('created_at', { ascending: false })
        .limit(200);
      if (err) throw err;
      setItems((data as unknown as AppNotification[]) ?? []);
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

  const unreadCount = useMemo(() => items.filter((n) => !n.read_at).length, [items]);
  const filtered = useMemo(() => (filter === 'unread' ? items.filter((n) => !n.read_at) : items), [items, filter]);

  const markRead = async (n: AppNotification) => {
    if (n.read_at) return;
    try {
      const { error: err } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', n.id).eq('workspace_id', workspace!.id);
      if (err) throw err;
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)));
      window.dispatchEvent(new Event('nexora:notifications'));
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const markAllRead = async () => {
    if (!workspace) return;
    try {
      const { error: err } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('workspace_id', workspace.id).is('read_at', null);
      if (err) throw err;
      const now = new Date().toISOString();
      setItems((prev) => prev.map((x) => (x.read_at ? x : { ...x, read_at: now })));
      window.dispatchEvent(new Event('nexora:notifications'));
      toast('All notifications marked as read.');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const remove = async (n: AppNotification) => {
    try {
      const { error: err } = await supabase.from('notifications').delete().eq('id', n.id).eq('workspace_id', workspace!.id);
      if (err) throw err;
      setItems((prev) => prev.filter((x) => x.id !== n.id));
      window.dispatchEvent(new Event('nexora:notifications'));
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <div className="page">
      <PageHeader
        title="Notifications"
        subtitle="In-app reminders for new leads, approvals, follow-ups, responses and conversions."
        actions={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => void load()}><RefreshCw size={16} /> Refresh</button>
            <button type="button" className="btn btn-secondary" onClick={() => void markAllRead()} disabled={unreadCount === 0}>
              <CheckCheck size={16} /> Mark all read
            </button>
          </>
        }
      />

      <Notice tone="info">
        <Bell size={15} /> In-app notifications work with no external provider. Email or external notifications remain off because no email provider is configured on the free tier.
      </Notice>

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <div className="pill-tabs" role="tablist" aria-label="Notification filters">
        <button type="button" role="tab" aria-selected={filter === 'all'} className={`pill-tab ${filter === 'all' ? 'pill-tab-active' : ''}`} onClick={() => setFilter('all')}>
          All <span className="tab-count">{items.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={filter === 'unread'} className={`pill-tab ${filter === 'unread' ? 'pill-tab-active' : ''}`} onClick={() => setFilter('unread')}>
          Unread <span className="tab-count">{unreadCount}</span>
        </button>
      </div>

      {loading ? (
        <Spinner label="Loading notifications…" />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<BellOff size={22} />}
          title={filter === 'unread' ? 'No unread notifications' : 'No notifications yet'}
          body="Add leads, submit messages for approval or schedule follow-ups to see notifications here."
        />
      ) : (
        <div className="list-cards">
          {filtered.map((n) => {
            const meta = TYPE_META[n.type] ?? TYPE_META.info;
            const Icon = meta.icon;
            const link = entityLink(n);
            return (
              <article key={n.id} className={`card notif-card ${n.read_at ? '' : 'notif-unread'}`}>
                <div className="notif-icon"><Icon size={18} /></div>
                <div className="notif-main">
                  <div className="item-head">
                    <div>
                      <h3>{n.title}</h3>
                      <div className="row gap wrap">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        <span className="muted small" title={formatDateTime(n.created_at)}>{relativeTime(n.created_at)}</span>
                        {!n.read_at ? <span className="unread-dot" aria-label="Unread" /> : null}
                      </div>
                    </div>
                    <div className="row gap">
                      {!n.read_at ? (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void markRead(n)}>Mark read</button>
                      ) : null}
                      <button type="button" className="icon-btn icon-btn-danger" aria-label="Delete notification" title="Delete notification" onClick={() => void remove(n)}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                  {n.body ? <p>{n.body}</p> : null}
                  {link ? (
                    <Link to={link} className="link-arrow" onClick={() => void markRead(n)}>
                      Open related item
                    </Link>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
