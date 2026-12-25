import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { User, Building2, Bot, Plug, KeyRound, RefreshCw, ShieldCheck, CheckCircle2, AlertTriangle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { errorMessage } from '../lib/validation';
import { fetchAiStatus, type AiStatus } from '../lib/ai';
import { formatDateTime } from '../lib/format';
import { logAudit } from '../lib/audit';
import { LANGUAGES, type AiUsageLog, type Integration, type Language } from '../lib/types';
import { Badge, Field, Notice, PageHeader, Spinner } from '../components/ui';

const PROVIDERS = [
  { id: 'openrouter', name: 'OpenRouter (AI drafts)', enables: 'AI lead analysis, offers, messages, replies and follow-ups.', requirement: 'Requests first try free Kilo Gateway models (no key), then your OpenRouter free models, then a free Pollinations backup (no key). Add one or more OpenRouter keys in Supabase Edge Function secrets (OPENROUTER_API_KEY, OPENROUTER_API_KEY_1, …). Set KILO_ENABLED=false or POLLINATIONS_ENABLED=false to turn a provider off.', free: true },
  { id: 'email', name: 'Email sending', enables: 'Automatic email delivery after approval.', requirement: 'Needs an email provider (SMTP or API) connected server-side. Not configured: use Copy + Open email + Mark as manually sent.', free: false },
  { id: 'whatsapp', name: 'WhatsApp Business', enables: 'Automatic WhatsApp delivery after approval.', requirement: 'Needs WhatsApp Business API access from Meta. Not configured: manual workflow only.', free: false },
  { id: 'instagram', name: 'Instagram messaging', enables: 'Receive client DMs, prepare an AI reply and send it after your approval.', requirement: 'Official Meta Instagram API with Instagram Login. Add Supabase Edge Function secrets: META_INSTAGRAM_ACCESS_TOKEN, META_INSTAGRAM_ACCOUNT_ID, META_INSTAGRAM_VERIFY_TOKEN, META_APP_SECRET. First contact to a client who never messaged you stays manual because Meta API does not allow it.', free: true },
  { id: 'facebook', name: 'Facebook messaging', enables: 'Automatic Facebook messages after approval.', requirement: 'Needs a Meta app with messaging permissions. Not configured: manual workflow only.', free: false },
];

export default function SettingsPage() {
  const { workspace, profile, user, role, settings, refreshWorkspace } = useAuth();
  const { toast } = useToast();
  const [fullName, setFullName] = useState(profile?.full_name ?? '');
  const [company, setCompany] = useState(profile?.company ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [language, setLanguage] = useState<Language>(profile?.language ?? 'en');
  const [savingProfile, setSavingProfile] = useState(false);

  const [wsName, setWsName] = useState(workspace?.name ?? '');
  const [savingWs, setSavingWs] = useState(false);

  const [aiEnabled, setAiEnabled] = useState(settings?.ai_enabled ?? true);
  const [followUpDays, setFollowUpDays] = useState(String(settings?.follow_up_days ?? 3));
  const [notifyFollowups, setNotifyFollowups] = useState(settings?.notify_followups ?? true);
  const [dailyLimit, setDailyLimit] = useState(String(settings?.daily_ai_limit ?? 60));
  const [minScore, setMinScore] = useState(String(settings?.min_qualification_score ?? 40));
  const [maxAttempts, setMaxAttempts] = useState(String(settings?.max_outreach_attempts ?? 3));
  const [pauseOnOptOut, setPauseOnOptOut] = useState(settings?.pause_on_opt_out ?? true);
  const [savingSettings, setSavingSettings] = useState(false);

  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [aiLoading, setAiLoading] = useState(true);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [usage, setUsage] = useState<AiUsageLog[]>([]);
  const [loadingData, setLoadingData] = useState(true);

  useEffect(() => {
    setFullName(profile?.full_name ?? '');
    setCompany(profile?.company ?? '');
    setPhone(profile?.phone ?? '');
    setLanguage(profile?.language ?? 'en');
  }, [profile]);

  useEffect(() => {
    setWsName(workspace?.name ?? '');
  }, [workspace]);

  useEffect(() => {
    setAiEnabled(settings?.ai_enabled ?? true);
    setFollowUpDays(String(settings?.follow_up_days ?? 3));
    setNotifyFollowups(settings?.notify_followups ?? true);
    setDailyLimit(String(settings?.daily_ai_limit ?? 60));
    setMinScore(String(settings?.min_qualification_score ?? 40));
    setMaxAttempts(String(settings?.max_outreach_attempts ?? 3));
    setPauseOnOptOut(settings?.pause_on_opt_out ?? true);
  }, [settings]);

  const loadMeta = useCallback(async () => {
    if (!workspace) return;
    setLoadingData(true);
    try {
      const [statusRes, intRes, logsRes] = await Promise.all([
        fetchAiStatus().catch(() => null),
        supabase.from('integrations').select('*').eq('workspace_id', workspace.id),
        supabase.from('ai_usage_logs').select('*').eq('workspace_id', workspace.id).order('created_at', { ascending: false }).limit(20),
      ]);
      if (statusRes?.ok) setAiStatus(statusRes.data ?? null);
      setIntegrations((intRes.data as unknown as Integration[]) ?? []);
      setUsage((logsRes.data as unknown as AiUsageLog[]) ?? []);
    } finally {
      setAiLoading(false);
      setLoadingData(false);
    }
  }, [workspace]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSavingProfile(true);
    try {
      const { error: err } = await supabase
        .from('profiles')
        .update({ full_name: fullName.trim().slice(0, 100), company: company.trim().slice(0, 120), phone: phone.trim().slice(0, 40), language })
        .eq('id', user.id);
      if (err) throw err;
      toast('Profile saved.');
      await refreshWorkspace();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const saveWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    if (!wsName.trim()) {
      toast('Workspace name is required.', 'error');
      return;
    }
    setSavingWs(true);
    try {
      const { error: err } = await supabase.from('workspaces').update({ name: wsName.trim().slice(0, 120) }).eq('id', workspace.id);
      if (err) throw err;
      await logAudit(workspace.id, 'workspace.renamed', 'workspace', workspace.id, { name: wsName.trim() });
      toast('Workspace saved.');
      await refreshWorkspace();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSavingWs(false);
    }
  };

  const saveAutomation = async (e: FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    const days = Number(followUpDays);
    const limit = Number(dailyLimit);
    const score = Number(minScore);
    const attempts = Number(maxAttempts);
    if (!Number.isInteger(days) || days < 1 || days > 60) {
      toast('Follow-up days must be between 1 and 60.', 'error');
      return;
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      toast('Daily AI limit must be between 1 and 500.', 'error');
      return;
    }
    if (!Number.isInteger(score) || score < 0 || score > 100) {
      toast('Minimum qualification score must be between 0 and 100.', 'error');
      return;
    }
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 20) {
      toast('Max outreach attempts must be between 1 and 20.', 'error');
      return;
    }
    setSavingSettings(true);
    try {
      if (settings) {
        const { error: err } = await supabase
          .from('automation_settings')
          .update({ ai_enabled: aiEnabled, follow_up_days: days, notify_followups: notifyFollowups, daily_ai_limit: limit, min_qualification_score: score, max_outreach_attempts: attempts, pause_on_opt_out: pauseOnOptOut })
          .eq('id', settings.id)
          .eq('workspace_id', workspace.id);
        if (err) throw err;
      } else {
        const { error: err } = await supabase
          .from('automation_settings')
          .insert({ workspace_id: workspace.id, ai_enabled: aiEnabled, follow_up_days: days, notify_followups: notifyFollowups, daily_ai_limit: limit, min_qualification_score: score, max_outreach_attempts: attempts, pause_on_opt_out: pauseOnOptOut });
        if (err) throw err;
      }
      await logAudit(workspace.id, 'settings.updated', 'automation_settings', settings?.id ?? null);
      toast('Automation settings saved.');
      await refreshWorkspace();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      toast('Use at least 8 characters with letters and numbers.', 'error');
      return;
    }
    setSavingPassword(true);
    try {
      const { error: err } = await supabase.auth.updateUser({ password: newPassword });
      if (err) throw err;
      setNewPassword('');
      toast('Password updated.');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSavingPassword(false);
    }
  };

  const canEditWorkspace = role === 'owner' || role === 'admin';
  const integrationRow = (id: string) => integrations.find((i) => i.provider === id) ?? null;

  return (
    <div className="page">
      <PageHeader title="Settings" subtitle="Manage your profile, workspace, AI automation, limits and integrations." />

      <div className="grid-2">
        <section className="card">
          <div className="card-head"><h2><User size={17} /> Your profile</h2></div>
          <form onSubmit={saveProfile} className="form-grid">
            <Field label="Full name" htmlFor="set-name">
              <input id="set-name" type="text" autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
            </Field>
            <Field label="Email (sign-in)" htmlFor="set-email">
              <input id="set-email" type="email" value={profile?.email ?? user?.email ?? ''} disabled readOnly />
            </Field>
            <Field label="Company or activity" htmlFor="set-company">
              <input id="set-company" type="text" value={company} onChange={(e) => setCompany(e.target.value)} />
            </Field>
            <Field label="Phone (optional)" htmlFor="set-phone">
              <input id="set-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </Field>
            <Field label="Preferred language" htmlFor="set-lang" className="span-2">
              <select id="set-lang" value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
                {LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </Field>
            <div className="span-2">
              <button type="submit" className="btn btn-primary" disabled={savingProfile}>{savingProfile ? 'Saving…' : 'Save profile'}</button>
            </div>
          </form>
        </section>

        <div className="stack">
          <section className="card">
            <div className="card-head"><h2><Building2 size={17} /> Workspace</h2><Badge tone="neutral">{role ?? 'member'}</Badge></div>
            <form onSubmit={saveWorkspace} className="form-grid">
              <Field label="Workspace name" htmlFor="set-ws" className="span-2" hint={canEditWorkspace ? undefined : 'Only owners and admins can rename the workspace.'}>
                <input id="set-ws" type="text" value={wsName} onChange={(e) => setWsName(e.target.value)} disabled={!canEditWorkspace} />
              </Field>
              <div className="span-2">
                <button type="submit" className="btn btn-primary" disabled={savingWs || !canEditWorkspace}>{savingWs ? 'Saving…' : 'Save workspace'}</button>
              </div>
            </form>
            <p className="muted small">Workspace data is isolated with row-level security. Members can only read and change records in their own workspace.</p>
          </section>

          <section className="card">
            <div className="card-head"><h2><KeyRound size={17} /> Change password</h2></div>
            <form onSubmit={changePassword} className="form-grid">
              <Field label="New password" htmlFor="set-password" className="span-2" hint="At least 8 characters, with letters and numbers.">
                <input id="set-password" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
              </Field>
              <div className="span-2">
                <button type="submit" className="btn btn-secondary" disabled={savingPassword || !newPassword}>{savingPassword ? 'Updating…' : 'Update password'}</button>
              </div>
            </form>
          </section>
        </div>
      </div>

      <section className="card">
        <div className="card-head"><h2><Bot size={17} /> AI and automation</h2></div>
        <form onSubmit={saveAutomation} className="form-grid">
          {!canEditWorkspace ? (
            <div className="span-2"><Notice tone="info">Only workspace owners and admins can change automation settings.</Notice></div>
          ) : null}
          <label className="check-label span-2">
            <input type="checkbox" checked={aiEnabled} onChange={(e) => setAiEnabled(e.target.checked)} disabled={!canEditWorkspace} />
            Allow AI requests from this workspace (when an AI provider is configured)
          </label>
          <label className="check-label span-2">
            <input type="checkbox" checked={notifyFollowups} onChange={(e) => setNotifyFollowups(e.target.checked)} disabled={!canEditWorkspace} />
            Create in-app notifications for due follow-ups
          </label>
          <Field label="Default follow-up delay (days)" htmlFor="set-days" hint="Used as the default due date for new follow-ups. 1–60 days.">
            <input id="set-days" type="number" min={1} max={60} value={followUpDays} onChange={(e) => setFollowUpDays(e.target.value)} disabled={!canEditWorkspace} />
          </Field>
          <Field label="Daily AI request limit" htmlFor="set-limit" hint="Per workspace, UTC day. 1–500. Free AI providers also have their own limits.">
            <input id="set-limit" type="number" min={1} max={500} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} disabled={!canEditWorkspace} />
          </Field>
          <Field label="Minimum lead qualification score" htmlFor="set-score" hint="Leads below this score are not shown as qualified. 0–100.">
            <input id="set-score" type="number" min={0} max={100} value={minScore} onChange={(e) => setMinScore(e.target.value)} disabled={!canEditWorkspace} />
          </Field>
          <Field label="Max outreach attempts" htmlFor="set-attempts" hint="Messages prepared per lead. 1–20.">
            <input id="set-attempts" type="number" min={1} max={20} value={maxAttempts} onChange={(e) => setMaxAttempts(e.target.value)} disabled={!canEditWorkspace} />
          </Field>
          <label className="check-label span-2">
            <input type="checkbox" checked={pauseOnOptOut} onChange={(e) => setPauseOnOptOut(e.target.checked)} disabled={!canEditWorkspace} />
            Pause an active campaign when a lead opts out
          </label>
          <div className="span-2">
            <button type="submit" className="btn btn-primary" disabled={savingSettings || !canEditWorkspace}>{savingSettings ? 'Saving…' : 'Save automation settings'}</button>
          </div>
        </form>
      </section>

      <section className="card">
        <div className="card-head">
          <h2><Plug size={17} /> Integrations and AI status</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadMeta()}><RefreshCw size={14} /> Refresh status</button>
        </div>
        {aiLoading ? (
          <Spinner label="Checking AI status…" />
        ) : (
          <Notice tone={aiStatus?.configured ? 'success' : 'warning'}>
            <strong>{aiStatus?.configured ? 'AI provider connected.' : 'AI provider not configured.'}</strong>{' '}
            {aiStatus?.message ?? 'The edge function status could not be loaded.'}
            {aiStatus ? ` Free limits: ${aiStatus.limits.perMinute} requests/min, ${aiStatus.limits.perDay} default/day, ${aiStatus.limits.discoveryPerHour} discovery searches/hour.` : ''}
          </Notice>
        )}
        <div className="integration-list">
          {PROVIDERS.map((p) => {
            const row = integrationRow(p.id);
            const isAi = p.id === 'openrouter';
            const isInstagram = p.id === 'instagram';
            const connected = isAi
              ? Boolean(aiStatus?.configured)
              : isInstagram
                ? Boolean(aiStatus?.instagram?.configured)
                : row?.status === 'connected';
            const ig = aiStatus?.instagram;
            const missingIgSecrets = ig
              ? [
                  !ig.token_set ? 'META_INSTAGRAM_ACCESS_TOKEN' : '',
                  !ig.account_id_set ? 'META_INSTAGRAM_ACCOUNT_ID' : '',
                  !ig.verify_token_set ? 'META_INSTAGRAM_VERIFY_TOKEN' : '',
                  !ig.app_secret_set ? 'META_APP_SECRET' : '',
                ].filter(Boolean)
              : [];
            return (
              <article key={p.id} className="integration-card">
                <div className="item-head">
                  <div>
                    <h3>{p.name}</h3>
                    <p className="muted small">{p.enables}</p>
                  </div>
                  <Badge tone={connected ? 'success' : 'warning'}>
                    {connected ? <><CheckCircle2 size={12} /> Connected</> : <><AlertTriangle size={12} /> Not configured</>}
                  </Badge>
                </div>
                <p className="small">{p.requirement}</p>
                {isAi && aiStatus?.models?.length ? (
                  <p className="muted small">OpenRouter free model order (tried after Kilo Gateway): {aiStatus.models.join(' → ')} → Pollinations backup (when needed)</p>
                ) : null}
                {isAi && aiStatus?.keys ? (
                  <p className="muted small">Connected AI keys: {aiStatus.keys}</p>
                ) : null}
                {isInstagram && ig ? (
                  <div className="stack">
                    <p className="muted small">
                      {missingIgSecrets.length === 0
                        ? 'All Instagram secrets are set.'
                        : `Missing Supabase secrets: ${missingIgSecrets.join(', ')}`}
                    </p>
                    <p className="muted small">
                      Webhook URL for Meta (subscribe to the <code>messages</code> field): <code>{ig.webhook_url}</code>
                    </p>
                    <p className="muted small">
                      The official API sends replies only inside the {ig.window_hours}-hour window after the client sends you a DM. Manual workflow stays available: copy the approved message, open Instagram and mark it as manually sent.
                    </p>
                  </div>
                ) : null}
                {!isAi && !isInstagram ? <p className="muted small">Manual workflow available now: copy the approved message, open the channel and mark it as manually sent.</p> : null}
              </article>
            );
          })}
        </div>
        <p className="muted small"><ShieldCheck size={13} /> API keys are stored only in server-side Supabase secrets. They never appear in this app's code or browser requests.</p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>AI usage log</h2>
          <span className="muted small">Latest 20 requests · model fallback and rate limits are logged</span>
        </div>
        {loadingData ? (
          <Spinner label="Loading usage…" />
        ) : usage.length === 0 ? (
          <p className="muted small">No AI requests logged yet. Rule-based template use does not consume AI quota and is logged in lead activity instead.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Date</th><th>Task</th><th>Model</th><th>Status</th><th>Tokens</th><th>Latency</th></tr>
              </thead>
              <tbody>
                {usage.map((u) => (
                  <tr key={u.id}>
                    <td data-label="Date">{formatDateTime(u.created_at)}</td>
                    <td data-label="Task">{u.task}</td>
                    <td data-label="Model">{u.model || '—'}</td>
                    <td data-label="Status"><Badge tone={u.status === 'success' ? 'success' : u.status === 'not_configured' ? 'warning' : 'danger'}>{u.status}</Badge></td>
                    <td data-label="Tokens">{u.prompt_tokens + u.completion_tokens}</td>
                    <td data-label="Latency">{u.latency_ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
