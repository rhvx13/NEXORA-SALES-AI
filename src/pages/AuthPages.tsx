import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, Sparkles, ShieldCheck, Radar, ShieldAlert } from 'lucide-react';
import { supabase, supabaseConfigured, baseUrl } from '../lib/supabase';
import { errorMessage, validateSignup } from '../lib/validation';
import { Field, Notice } from '../components/ui';

type Mode = 'login' | 'signup' | 'forgot' | 'reset';

const LOGO_SRC = `${import.meta.env.BASE_URL}logo.png`;

const FEATURES = [
  { icon: Radar, text: 'Find local businesses from public map data' },
  { icon: Sparkles, text: 'AI analysis, offers and outreach drafts' },
  { icon: ShieldCheck, text: 'Every message waits for your approval' },
];

export default function AuthPages({ mode }: { mode: Mode }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [company, setCompany] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'info' | 'success' | 'danger'; text: string } | null>(null);

  useEffect(() => {
    if (mode !== 'reset') return;
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') setMessage({ tone: 'info', text: 'Recovery link verified. Choose a new password below.' });
    });
    return () => sub.subscription.unsubscribe();
  }, [mode]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setErrors({});
    if (!supabaseConfigured) {
      setMessage({ tone: 'danger', text: 'Supabase is not configured for this build.' });
      return;
    }
    setBusy(true);
    try {
      if (mode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
        navigate('/dashboard', { replace: true });
      } else if (mode === 'signup') {
        const validation = validateSignup(email, password, fullName, company);
        setErrors(validation);
        if (Object.keys(validation).length > 0) return;
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { full_name: fullName.trim(), company: company.trim() } },
        });
        if (error) throw error;
        if (data.session) {
          navigate('/dashboard', { replace: true });
        } else {
          setMessage({
            tone: 'success',
            text: 'Account created. Check your inbox for the confirmation link, then sign in. On the free Supabase email service, delivery can take a few minutes and is rate-limited.',
          });
        }
      } else if (mode === 'forgot') {
        if (!email.trim()) {
          setErrors({ email: 'Enter your account email.' });
          return;
        }
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${baseUrl()}reset-password`,
        });
        if (error) throw error;
        setMessage({
          tone: 'success',
          text: 'If an account exists for this email, a password reset link has been sent. The free Supabase email service is rate-limited.',
        });
      } else {
        if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
          setErrors({ password: 'Use at least 8 characters with letters and numbers.' });
          return;
        }
        const { error } = await supabase.auth.updateUser({ password });
        if (error) throw error;
        setMessage({ tone: 'success', text: 'Password updated. You can now continue to your dashboard.' });
        window.setTimeout(() => navigate('/dashboard', { replace: true }), 800);
      }
    } catch (err) {
      setMessage({ tone: 'danger', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const titles: Record<Mode, { title: string; sub: string; cta: string }> = {
    login: { title: 'Welcome back', sub: 'Sign in to continue your sales work.', cta: 'Sign in' },
    signup: { title: 'Create your workspace', sub: 'Start with the QR menu campaign. Add more services later.', cta: 'Create account' },
    forgot: { title: 'Reset your password', sub: 'We will send a recovery link to your email.', cta: 'Send reset link' },
    reset: { title: 'Choose a new password', sub: 'Enter a new password for your account.', cta: 'Update password' },
  };
  const t = titles[mode];

  return (
    <div className="auth-layout">
      <section className="auth-hero">
        <div className="auth-brand">
          <div className="brand-mark brand-mark-logo">
            <img src={LOGO_SRC} alt="" />
          </div>
          <div className="brand-text">
            <strong>VORZALUNE</strong>
            <span>SALES AI</span>
          </div>
        </div>
        <h1>Find prospects. Prepare offers. Send only what you approve.</h1>
        <p className="auth-hero-sub">
          A focused sales workspace for small businesses and independent service providers. Built around verified public data and human approval.
        </p>
        <ul className="auth-feature-list">
          {FEATURES.map((f) => {
            const Icon = f.icon;
            return (
              <li key={f.text}>
                <span className="feature-icon">
                  <Icon size={16} />
                </span>
                {f.text}
              </li>
            );
          })}
        </ul>
        <div className="auth-trust">
          <ShieldAlert size={16} />
          <span>No automatic sending. No invented contact details.</span>
        </div>
      </section>

      <section className="auth-panel">
        <form className="auth-card" onSubmit={submit} noValidate>
          <div className="auth-card-head">
            <h2>{t.title}</h2>
            <p className="muted">{t.sub}</p>
          </div>

          {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

          {mode === 'signup' ? (
            <>
              <Field label="Full name" htmlFor="fullName" error={errors.fullName}>
                <input id="fullName" type="text" autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Your name" />
              </Field>
              <Field label="Company or activity (optional)" htmlFor="company" error={errors.company}>
                <input id="company" type="text" autoComplete="organization" value={company} onChange={(e) => setCompany(e.target.value)} placeholder="e.g. Studio Menu" />
              </Field>
            </>
          ) : null}

          {mode !== 'reset' ? (
            <Field label="Email" htmlFor="email" error={errors.email}>
              <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required />
            </Field>
          ) : null}

          {mode !== 'forgot' ? (
            <Field
              label={mode === 'reset' ? 'New password' : 'Password'}
              htmlFor="password"
              error={errors.password}
              hint={mode === 'signup' ? 'At least 8 characters, with letters and numbers.' : undefined}
            >
              <input
                id="password"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
              />
            </Field>
          ) : null}

          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Please wait…' : t.cta}
            {!busy ? <ArrowRight size={16} /> : null}
          </button>

          <div className="auth-links">
            {mode === 'login' ? (
              <>
                <Link to="/forgot-password">Forgot password?</Link>
                <Link to="/signup">Create an account</Link>
              </>
            ) : mode === 'signup' ? (
              <Link to="/login">Already have an account? Sign in</Link>
            ) : mode === 'forgot' ? (
              <Link to="/login">Back to sign in</Link>
            ) : (
              <Link to="/login">Back to sign in</Link>
            )}
          </div>

          {mode === 'signup' ? (
            <p className="auth-fineprint">
              <Check size={13} /> Free tier only: Supabase free plan and free OpenRouter models when configured.
            </p>
          ) : null}
        </form>
      </section>
    </div>
  );
}
