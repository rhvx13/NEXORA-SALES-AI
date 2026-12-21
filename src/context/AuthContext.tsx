import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/validation';
import type { AutomationSettings, Campaign, Profile, Service, Workspace } from '../lib/types';

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  workspace: Workspace | null;
  role: string | null;
  services: Service[];
  campaigns: Campaign[];
  settings: AutomationSettings | null;
  loading: boolean;
  workspaceError: string | null;
  refreshWorkspace: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [settings, setSettings] = useState<AutomationSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const loadedUserId = useRef<string | null>(null);

  const loadWorkspace = useCallback(async (userId: string) => {
    setWorkspaceError(null);
    try {
      const { data: memberRows, error: memberError } = await supabase
        .from('workspace_members')
        .select('role, workspace:workspaces(*)')
        .eq('user_id', userId)
        .limit(1);
      if (memberError) throw memberError;
      const member = memberRows?.[0] as { role: string; workspace: Workspace | Workspace[] } | undefined;
      const ws = member ? (Array.isArray(member.workspace) ? member.workspace[0] : member.workspace) : null;
      if (!ws) {
        setWorkspaceError('No workspace is linked to this account yet. Try signing out and in again, or contact support.');
        setWorkspace(null);
        return;
      }
      setWorkspace(ws);
      setRole(member?.role ?? null);

      const [profileRes, servicesRes, campaignsRes, settingsRes] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
        supabase.from('services').select('*').eq('workspace_id', ws.id).order('created_at', { ascending: true }),
        supabase.from('campaigns').select('*').eq('workspace_id', ws.id).order('created_at', { ascending: true }),
        supabase.from('automation_settings').select('*').eq('workspace_id', ws.id).maybeSingle(),
      ]);
      setProfile((profileRes.data as Profile | null) ?? null);
      setServices((servicesRes.data as Service[] | null) ?? []);
      setCampaigns((campaignsRes.data as Campaign[] | null) ?? []);
      setSettings((settingsRes.data as AutomationSettings | null) ?? null);

      // Create due follow-up notifications (idempotent, server-side).
      if (settingsRes.data?.notify_followups !== false) {
        await supabase.rpc('refresh_due_notifications', { p_workspace: ws.id });
      }
    } catch (err) {
      setWorkspaceError(errorMessage(err));
    }
  }, []);

  const refreshWorkspace = useCallback(async () => {
    const { data } = await supabase.auth.getUser();
    if (data.user) await loadWorkspace(data.user.id);
  }, [loadWorkspace]);

  useEffect(() => {
    let active = true;
    if (!import.meta.env.VITE_SUPABASE_URL) {
      setLoading(false);
      return;
    }
    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (!active) return;
        setSession(data.session);
        if (data.session?.user) {
          loadedUserId.current = data.session.user.id;
          await loadWorkspace(data.session.user.id);
        }
        if (active) setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });

    const { data: sub } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      if (event === 'SIGNED_OUT' || !newSession) {
        loadedUserId.current = null;
        setProfile(null);
        setWorkspace(null);
        setRole(null);
        setServices([]);
        setCampaigns([]);
        setSettings(null);
        return;
      }
      const uid = newSession.user.id;
      if (loadedUserId.current !== uid) {
        loadedUserId.current = uid;
        void loadWorkspace(uid).then(() => setLoading(false));
      }
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [loadWorkspace]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      profile,
      workspace,
      role,
      services,
      campaigns,
      settings,
      loading,
      workspaceError,
      refreshWorkspace,
      signOut,
    }),
    [session, profile, workspace, role, services, campaigns, settings, loading, workspaceError, refreshWorkspace, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
