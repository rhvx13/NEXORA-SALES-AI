import { createClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

export const supabaseConfigured = Boolean(url && anonKey);
export const SUPABASE_URL = url ?? 'https://not-configured.supabase.co';
export const SUPABASE_ANON_KEY = anonKey ?? 'not-configured';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'implicit',
  },
});

export function baseUrl(): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}`;
}
