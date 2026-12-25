# RUVANTIR SALES AI

AI-assisted customer acquisition and sales management for small businesses and independent service providers.

RUVANTIR SALES AI is a separate application from RUVANTIR CONNECT. It does not touch the RUVANTIR CONNECT code, database or edge functions.

## What is included

- Email/password authentication, password reset, profile and account settings (Supabase Auth)
- Dashboard with real counts from the database
- Lead Discovery from public OpenStreetMap data, called from the user's browser (Photon / Nominatim / Open-Meteo geocoding + Overpass mirrors, no API key). The Supabase edge runtime IP is blocked (HTTP 403) by the public geocoders, so discovery does not depend on the edge function. Search usage is logged and limited to 12 searches per hour per workspace.
- Lead CRM: add, edit, delete with confirmation, search, filters, sort, CSV import/export, duplicate prevention
- Transparent 0–100 lead score with visible factors
- AI service layer in a Supabase Edge Function: analysis, offers, messages, reply suggestions, follow-ups
  - Free model chain with automatic fallback: Kilo Gateway free models (no key), then OpenRouter free models with the server-side keys (tried one by one, fastest working models first), then Pollinations classic backup (no key). Each provider has a timeout; usage and model are logged
  - Rate limits, timeouts and usage log; set `KILO_ENABLED=false` or `POLLINATIONS_ENABLED=false` to disable a no-key provider
  - Clear rule-based draft templates (labelled) when no AI key is configured or AI is unavailable
- Offer generator (user-entered price only, editable, saved)
- Standalone AI Assistant chat page using the configured free models, with per-user history
- Message writer for email, WhatsApp, Instagram and Facebook in English, French and Arabic
- Approval Center: approve, reject, edit, save as draft; no message can be sent without approval (enforced in the database)
- Manual sending workflow: copy, open channel, confirm "mark as manually sent"
- Follow-up Manager with due notifications; database blocks follow-ups after a reply, opt-out or closed lead
- Customer response tracking with AI suggested replies (never sent automatically)
- In-app notifications, analytics with date filters, campaigns and services management
- Default campaign: Digital restaurant menus with QR codes (editable)

## Repository layout

- `src/` — React + TypeScript application
- `supabase/migrations/` — versioned SQL migrations (schema, RLS, triggers, RPCs)
- `supabase/functions/nexora-ai/` — server-side AI edge function (Deno); also keeps a server discovery action for environments where public map services allow the server IP
- `tests/` — Vitest unit tests and a live backend integration test script
- `.github/workflows/deploy.yml` — lint, type check, tests, build and GitHub Pages deploy

## External configuration still required

1. **AI provider (free models):** the function uses free providers in this order: (a) Kilo Gateway anonymous free models at `https://ai-gateway.kilo.ai/api/v1/chat/completions` (no key, free model IDs only, per-IP limit; prompts may be logged by upstream providers), (b) OpenRouter free models with your keys, (c) Pollinations classic backup at `https://text.pollinations.ai/openai` (no key, anonymous limit: 1 reply per 45 seconds per shared network, so it is a last-resort backup only). Add one or more OpenRouter keys as `OPENROUTER_API_KEY`, `OPENROUTER_API_KEY_1`, `OPENROUTER_API_KEY_2`, … in Supabase Dashboard → Project Settings → Edge Functions → Secrets. OpenRouter models are tried one by one. When a model is rate-limited upstream (OpenRouter 429 with `provider_*` metadata), the key stays active and the next free model is tried; only a key-level 429/402 limit moves to the next key and cools that key down for later requests. Keys rotate between requests. Optional environment values: `KILO_ENABLED=false`, `POLLINATIONS_ENABLED=false`, `POLLINATIONS_MODEL`, `OPENROUTER_MODELS` (comma-separated free model IDs), and rate limits `AI_RATE_LIMIT_PER_MIN`, `AI_DAILY_LIMIT`, `DISCOVERY_RATE_LIMIT_PER_HOUR`. Failed OpenRouter attempts can count toward the free daily limit (20 requests/min, 50/day per account without credits), so never put paid models in `OPENROUTER_MODELS`. Without any provider the app works with clearly labelled rule-based templates and discovery still works.
2. **Message sending (email/WhatsApp/Facebook):** no sending provider is connected. Approve a message, copy it, open the channel, send it yourself, then click "Mark as manually sent".
3. **Instagram messaging (official Meta API, optional):** add Supabase Edge Function secrets `META_INSTAGRAM_ACCESS_TOKEN`, `META_INSTAGRAM_ACCOUNT_ID`, `META_INSTAGRAM_VERIFY_TOKEN`, `META_APP_SECRET` (and optionally `META_INSTAGRAM_WORKSPACE_ID`, `META_GRAPH_VERSION`), set the Meta webhook to `https://<project-ref>.supabase.co/functions/v1/nexora-ai?action=instagram_webhook` with the `messages` field, and subscribe with the same verify token. Incoming client DMs create a lead/response and an AI reply draft in the Approval Center. After approval, `Send via Instagram` sends it through the Meta API. Meta only allows API replies within 24 hours of the client's last message; first contact stays manual.
3. **Supabase Auth redirect URLs:** add the deployed site URL (and `.../reset-password`) to Authentication → URL Configuration so password reset emails redirect correctly.
5. **Campaign automation columns (run migration 0005, 0006 and 0007):** these add campaign budget, target languages, business types, lead caps, outreach limits and pause conditions, plus workspace automation limits and a channel list. They are additive and safe to re-run.

4. **Supabase Auth redirect URLs and email service:** the free built-in email service is heavily rate-limited (a few emails per hour). For reliable confirmation and reset emails, attach your own free SMTP provider in Supabase Auth settings. Alternatively, confirm users manually in the Supabase dashboard.

## Security hardening

Migration `0010_security_hardening.sql` (with follow-up fixes `0011` and `0012`) and the December 2026 app update add server-enforced protections:

- **Roles:** viewers are read-only. Owners and admins review messages, manage services, offers, campaigns, prices, automation settings and integrations. Owners alone manage owner membership. Members prepare leads, notes, drafts, follow-ups and responses and can send approved messages. A guard trigger blocks owner-role escalation in `workspace_members`.
- **Approval integrity:** only owners/admins can change approvals; the reviewer is always the signed-in user. Messages cannot leave draft/pending without an approved approval row. Internal send-lock and approval stamp columns are not writable by clients.
- **Workspace isolation:** linked records (lead, offer, message, service, campaign, conversation) must belong to the same workspace, in addition to row-level security.
- **Logs and integrations:** audit logs are append-only; AI usage, Instagram conversation/message tables are server-written; anonymous table access, authenticated `TRUNCATE`, and default `PUBLIC` function execution are removed.
- **Rate limits and races:** AI requests reserve a slot atomically with `claim_ai_request` (12/minute per user, daily workspace limit, advisory locks); Instagram sending uses an atomic claim (`claim_instagram_send`); webhook deliveries are deduplicated by signed payload plus unique Meta message id; due-follow-up notifications are serialized per workspace.
- **Web and browser:** PKCE auth flow, strict Content-Security-Policy, safe http/https link rendering, CSV export formula neutralization, 1 MB CSV import cap, prompt-injection instructions for all AI tasks, per-provider prompt trimming.
- **Supply chain:** GitHub Actions steps are pinned to commit SHAs and dependencies install with `npm ci --ignore-scripts`.
- **Supabase Auth:** email confirmation is on, minimum password length is 8, refresh-token rotation stays on. New users confirm their email before the first sign-in. If you need instant signup, turn Confirm email off in Supabase Dashboard → Authentication → Providers → Email. Leaked-password protection (HaveIBeenPwned) needs a Pro plan; enable it after upgrading. Add CAPTCHA in Authentication → Attack Protection for extra brute-force protection.

## Local development

```bash
npm install
cp .env.example .env.local   # fill in VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run dev
```

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Backend integration tests (create and remove two temporary users):

```bash
SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... node tests/integration/backend.test.mjs
```

## Deployment

Push to `main`. GitHub Actions runs lint, type check, unit tests and build, then deploys `dist/` to GitHub Pages using the repository variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
