import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate, useOutlet } from 'react-router-dom';
import {
  LayoutDashboard,
  Bot,
  Radar,
  Users,
  Megaphone,
  ShieldCheck,
  CalendarClock,
  MessageSquareReply,
  BarChart3,
  Bell,
  Settings,
  Menu,
  X,
  LogOut,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { supabase, supabaseConfigured } from '../lib/supabase';
import { initials } from '../lib/format';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/assistant', label: 'AI Assistant', icon: Bot },
  { to: '/discovery', label: 'Lead Discovery', icon: Radar },
  { to: '/leads', label: 'Leads CRM', icon: Users },
  { to: '/campaigns', label: 'Campaigns', icon: Megaphone },
  { to: '/approvals', label: 'Approval Center', icon: ShieldCheck },
  { to: '/followups', label: 'Follow-ups', icon: CalendarClock },
  { to: '/responses', label: 'Responses', icon: MessageSquareReply },
  { to: '/analytics', label: 'Analytics', icon: BarChart3 },
  { to: '/notifications', label: 'Notifications', icon: Bell },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export default function Layout() {
  const { profile, workspace, signOut, role } = useAuth();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const location = useLocation();
  const navigate = useNavigate();
  const outlet = useOutlet();
  const activeRouteKey = `${location.pathname}${location.search}`;
  const routeCache = useRef(new Map<string, React.ReactNode>());
  if (outlet && !routeCache.current.has(activeRouteKey)) {
    routeCache.current.set(activeRouteKey, outlet);
  }

  const loadUnread = useCallback(async () => {
    if (!workspace) return;
    const { count } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspace.id)
      .is('read_at', null);
    setUnread(count ?? 0);
  }, [workspace]);

  useEffect(() => {
    void loadUnread();
    const handler = () => void loadUnread();
    window.addEventListener('nexora:notifications', handler);
    return () => window.removeEventListener('nexora:notifications', handler);
  }, [loadUnread]);

  useEffect(() => {
    setOpen(false);
    window.scrollTo({ top: 0 });
  }, [location.pathname]);

  const handleSignOut = async () => {
    await signOut();
    navigate('/login', { replace: true });
  };

  const name = profile?.full_name || profile?.email || 'Account';
  const logoSrc = `${import.meta.env.BASE_URL}logo.png`;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${open ? 'sidebar-open' : ''}`} aria-label="Main navigation">
        <div className="brand-row">
          <div className="brand-mark brand-mark-logo">
            <img src={logoSrc} alt="" />
          </div>
          <div className="brand-text">
            <strong>RUVANTIR</strong>
            <span>SALES AI</span>
          </div>
          <button type="button" className="icon-btn sidebar-close" aria-label="Close menu" onClick={() => setOpen(false)}>
            <X size={18} />
          </button>
        </div>

        <nav className="nav-list">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `nav-item ${isActive ? 'nav-active' : ''}`}
              >
                <Icon size={18} />
                <span>{item.label}</span>
                {item.to === '/notifications' && unread > 0 ? <span className="nav-count">{unread}</span> : null}
              </NavLink>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="ws-chip">
            <span className="ws-label">Workspace</span>
            <strong>{workspace?.name ?? '—'}</strong>
            {role ? <span className="ws-role">{role}</span> : null}
          </div>
          <div className="user-row">
            <div className="avatar">{initials(name)}</div>
            <div className="user-meta">
              <strong>{name}</strong>
              <span>{profile?.email ?? ''}</span>
            </div>
            <button type="button" className="icon-btn" aria-label="Sign out" title="Sign out" onClick={handleSignOut}>
              <LogOut size={18} />
            </button>
          </div>
        </div>
      </aside>

      {open ? <div className="sidebar-scrim" onClick={() => setOpen(false)} role="presentation" /> : null}

      <div className="main-area">
        {!supabaseConfigured ? (
          <div className="config-banner">Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.</div>
        ) : null}
        <header className="mobile-top">
          <button type="button" className="icon-btn" aria-label="Open menu" onClick={() => setOpen(true)}>
            <Menu size={20} />
          </button>
          <div className="mobile-brand">
            <img className="mobile-logo" src={logoSrc} alt="" />
            <span>RUVANTIR SALES AI</span>
          </div>
          <NavLink to="/notifications" className="icon-btn notif-btn" aria-label={`Notifications (${unread} unread)`}>
            <Bell size={19} />
            {unread > 0 ? <span className="dot-count">{unread > 9 ? '9+' : unread}</span> : null}
          </NavLink>
        </header>
        <main className="content">
          {Array.from(routeCache.current.entries()).map(([key, element]) => (
            <div key={key} hidden={key !== activeRouteKey}>
              {element}
            </div>
          ))}
        </main>
      </div>
    </div>
  );
}
