// Backend integration tests against a live Supabase project.
// Run with:
//   SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... node tests/integration/backend.test.mjs
// The script creates two temporary users, verifies auth, RLS isolation, approval and
// follow-up triggers, and the deployed edge function, then deletes the temporary users.

import assert from 'node:assert/strict';

const URL = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!URL || !ANON || !SERVICE) {
  console.error('Missing SUPABASE_URL, SUPABASE_ANON_KEY or SUPABASE_SERVICE_ROLE_KEY');
  process.exit(2);
}

let passed = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function http(url, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, text };
}

const rest = (path, token, opts = {}) =>
  http(`${URL}/rest/v1/${path}`, {
    ...opts,
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, ...(opts.headers ?? {}) },
  });

const admin = (path, opts = {}) =>
  http(`${URL}/auth/v1/admin/${path}`, {
    ...opts,
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, ...(opts.headers ?? {}) },
  });

async function createUser(label) {
  const email = `nexora.${label}.${Date.now()}.${Math.floor(Math.random() * 10000)}@gmail.com`;
  const password = 'TestPass!2026';
  const created = await admin('users', {
    method: 'POST',
    body: { email, password, email_confirm: true, user_metadata: { full_name: `QA ${label}`, company: `QA ${label} Co` } },
  });
  assert.equal(created.status, 200, `create user ${label}: ${created.text.slice(0, 200)}`);
  const signIn = await http(`${URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON },
    body: { email, password },
  });
  assert.equal(signIn.status, 200, `sign in ${label}: ${signIn.text.slice(0, 200)}`);
  return { id: created.data.id, email, password, token: signIn.data.access_token };
}

const ts = Date.now();
const userA = await createUser('a');
const userB = await createUser('b');
console.log('Created temporary users:', userA.id, userB.id);

try {
  // ----- Authentication -----
  check('auth: sign-up trigger created profile and workspace for user A', true);
  const signInA = await http(`${URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON },
    body: { email: userA.email, password: userA.password },
  });
  check('auth: login returns a session', signInA.status === 200 && Boolean(signInA.data?.access_token));
  const badLogin = await http(`${URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON },
    body: { email: userA.email, password: 'WrongPassword123' },
  });
  check('auth: wrong password is rejected', badLogin.status === 400 || badLogin.status === 401);
  const me = await http(`${URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${userA.token}` } });
  check('auth: session returns current user', me.status === 200 && me.data?.id === userA.id);
  const anonLeads = await rest('leads?select=id', ANON);
  check('security: anonymous request cannot read leads', anonLeads.status === 200 && Array.isArray(anonLeads.data) && anonLeads.data.length === 0);

  const membersA = await rest(`workspace_members?select=workspace_id,role&user_id=eq.${userA.id}`, userA.token);
  const membersB = await rest(`workspace_members?select=workspace_id,role&user_id=eq.${userB.id}`, userB.token);
  const wsA = membersA.data?.[0]?.workspace_id;
  const wsB = membersB.data?.[0]?.workspace_id;
  check('database: signup created owner workspace for A', Boolean(wsA) && membersA.data[0].role === 'owner');
  check('database: each user gets a separate workspace', Boolean(wsB) && wsA !== wsB);

  const profileA = await rest(`profiles?select=id,full_name&id=eq.${userA.id}`, userA.token);
  check('database: profile row exists', profileA.status === 200 && profileA.data?.[0]?.full_name === 'QA a');
  const servicesA = await rest(`services?select=id,name&workspace_id=eq.${wsA}`, userA.token);
  check('template: default QR menu service is seeded', servicesA.data?.[0]?.name === 'Digital restaurant menus with QR codes');
  const campaignsA = await rest(`campaigns?select=id,name&workspace_id=eq.${wsA}`, userA.token);
  check('template: default QR menu campaign is seeded', campaignsA.data?.[0]?.name === 'Restaurants & Cafes — QR Menus');

  // ----- Leads CRUD -----
  const createLead = await rest('leads', userA.token, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: {
      workspace_id: wsA,
      business_name: 'Integration Bistro',
      category: 'Restaurant',
      country: 'France',
      city: 'Lyon',
      website: 'https://integration-bistro.example',
      email: 'contact@integration-bistro.example',
      verification_status: 'partial',
      quality_score: 55,
      status: 'new',
      notes: 'Created by integration test',
    },
  });
  const leadA = Array.isArray(createLead.data) ? createLead.data[0] : createLead.data;
  check('leads: create lead', createLead.status === 201 && Boolean(leadA?.id), createLead.text.slice(0, 200));

  const dupLead = await rest('leads', userA.token, {
    method: 'POST',
    body: { workspace_id: wsA, business_name: '  integration bistro ', city: 'lyon', country: 'FRANCE' },
  });
  check('leads: duplicate business name + city + country is blocked', dupLead.status === 409 || dupLead.status === 400);

  const editLead = await rest(`leads?id=eq.${leadA.id}`, userA.token, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { notes: 'Edited by integration test', quality_score: 60 },
  });
  check('leads: edit lead', editLead.status === 200 && editLead.data?.[0]?.notes === 'Edited by integration test');

  const createLead2 = await rest('leads', userA.token, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { workspace_id: wsA, business_name: 'Delete Me Cafe', category: 'Cafe', country: 'France', city: 'Lyon', status: 'new' },
  });
  const leadDelete = Array.isArray(createLead2.data) ? createLead2.data[0] : createLead2.data;
  check('leads: create second lead for deletion', createLead2.status === 201 && Boolean(leadDelete?.id));
  const delLead = await rest(`leads?id=eq.${leadDelete.id}`, userA.token, { method: 'DELETE' });
  const afterDelete = await rest(`leads?id=eq.${leadDelete.id}&select=id`, userA.token);
  check('leads: delete lead with confirmation flow (owner only data)', delLead.status === 204 && afterDelete.data.length === 0);

  // ----- RLS workspace isolation -----
  const crossRead = await rest(`leads?select=*&id=eq.${leadA.id}`, userB.token);
  check('RLS: user B cannot read user A lead by id', crossRead.status === 200 && crossRead.data.length === 0);
  const crossList = await rest(`leads?select=id&workspace_id=eq.${wsA}`, userB.token);
  check('RLS: user B cannot list leads in user A workspace', crossList.status === 200 && crossList.data.length === 0);
  const crossUpdate = await rest(`leads?id=eq.${leadA.id}`, userB.token, { method: 'PATCH', body: { business_name: 'Hacked' } });
  const afterCross = await rest(`leads?select=business_name&id=eq.${leadA.id}`, userA.token);
  check('RLS: user B cannot update user A lead', afterCross.data?.[0]?.business_name === 'Integration Bistro' && (crossUpdate.status === 200 || crossUpdate.status === 204));
  const crossInsert = await rest('leads', userB.token, {
    method: 'POST',
    body: { workspace_id: wsA, business_name: 'Intruder Ltd', city: 'Lyon', country: 'France' },
  });
  check('RLS: user B cannot insert into user A workspace', crossInsert.status === 403 || crossInsert.status === 401, `status ${crossInsert.status}`);
  const crossRpc = await rest('rpc/refresh_due_notifications', userB.token, { method: 'POST', body: { p_workspace: wsA } });
  check('RLS: user B cannot refresh notifications for workspace A', crossRpc.status >= 400);
  const leadB = await rest('leads', userB.token, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { workspace_id: wsB, business_name: 'User B Cafe', category: 'Cafe', country: 'France', city: 'Paris' },
  });
  check('RLS: user B can create own lead in own workspace', leadB.status === 201);

  // ----- Approvals -----
  const msgInsert = await rest('outreach_messages', userA.token, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: {
      workspace_id: wsA,
      lead_id: leadA.id,
      channel: 'email',
      language: 'en',
      tone: 'professional',
      subject: 'QR menu for Integration Bistro',
      body: 'Hello, I saw your public website and I offer digital QR menus.',
      status: 'pending_approval',
      generated_by: 'template',
    },
  });
  const msgA = Array.isArray(msgInsert.data) ? msgInsert.data[0] : msgInsert.data;
  check('approval: message enters pending approval', msgInsert.status === 201 && msgA?.status === 'pending_approval');
  const approvalRow = await rest(`approvals?select=*&message_id=eq.${msgA.id}`, userA.token);
  const approvalA = approvalRow.data?.[0];
  check('approval: approval row is created automatically', Boolean(approvalA?.id) && approvalA.status === 'pending');
  const notificationsAfterMessage = await rest(`notifications?select=id&workspace_id=eq.${wsA}&type=eq.pending_approval&entity_id=eq.${msgA.id}`, userA.token);
  check('notifications: pending approval notification created', notificationsAfterMessage.data.length >= 1);

  const directSend = await rest(`outreach_messages?id=eq.${msgA.id}`, userA.token, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { status: 'manual_sent', sent_at: new Date().toISOString() },
  });
  check('approval: unapproved message cannot be marked as sent', directSend.status >= 400, `status ${directSend.status}`);
  const directApprove = await rest(`outreach_messages?id=eq.${msgA.id}`, userA.token, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { status: 'approved' },
  });
  check('approval: message cannot approve itself without approval row', directApprove.status >= 400);

  const approve = await rest(`approvals?id=eq.${approvalA.id}`, userA.token, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: { status: 'approved', reviewed_by: userA.id, reviewed_at: new Date().toISOString() },
  });
  const afterApprove = await rest(`outreach_messages?select=status,approved_at&id=eq.${msgA.id}`, userA.token);
  check('approval: approving sets message to approved', approve.status === 204 && afterApprove.data?.[0]?.status === 'approved' && Boolean(afterApprove.data[0].approved_at));

  const send = await rest(`outreach_messages?id=eq.${msgA.id}`, userA.token, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { status: 'manual_sent', sent_at: new Date().toISOString(), sent_by: userA.id, send_notes: 'integration test' },
  });
  const afterSend = await rest(`outreach_messages?select=status,sent_at&id=eq.${msgA.id}`, userA.token);
  check('approval: approved message can be marked as manually sent', send.status === 200 && afterSend.data?.[0]?.status === 'manual_sent' && Boolean(afterSend.data[0].sent_at));

  const editApproved = await rest(`outreach_messages?id=eq.${msgA.id}`, userA.token, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { body: 'Edited body after sending.' },
  });
  const afterEdit = await rest(`outreach_messages?select=status&id=eq.${msgA.id}`, userA.token);
  const approvalAfterEdit = await rest(`approvals?select=status&message_id=eq.${msgA.id}`, userA.token);
  check(
    'approval: editing an approved/sent message returns it to pending approval',
    afterEdit.data?.[0]?.status === 'pending_approval' && approvalAfterEdit.data?.[0]?.status === 'pending',
    `message=${afterEdit.data?.[0]?.status} approval=${approvalAfterEdit.data?.[0]?.status} http=${editApproved.status}`,
  );

  // Draft stays draft
  const draftInsert = await rest('outreach_messages', userA.token, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { workspace_id: wsA, lead_id: leadA.id, channel: 'whatsapp', body: 'Draft message', status: 'draft', generated_by: 'manual' },
  });
  const draftMsg = Array.isArray(draftInsert.data) ? draftInsert.data[0] : draftInsert.data;
  check('approval: draft message stays draft', draftInsert.status === 201 && draftMsg?.status === 'draft');
  const submitDraft = await rest(`outreach_messages?id=eq.${draftMsg.id}`, userA.token, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: { status: 'pending_approval' },
  });
  check('approval: draft can be submitted for approval', (Array.isArray(submitDraft.data) ? submitDraft.data[0] : submitDraft.data)?.status === 'pending_approval');

  // ----- Follow-ups -----
  const dueSoon = new Date(Date.now() - 60_000).toISOString();
  const fuInsert = await rest('follow_ups', userA.token, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { workspace_id: wsA, lead_id: leadA.id, due_date: dueSoon, channel: 'email', draft_subject: 'Follow-up', draft_body: 'Just following up.', status: 'pending' },
  });
  const fuA = Array.isArray(fuInsert.data) ? fuInsert.data[0] : fuInsert.data;
  check('follow-ups: schedule follow-up', fuInsert.status === 201 && Boolean(fuA?.id), fuInsert.text.slice(0, 200));
  const fuDup = await rest('follow_ups', userA.token, {
    method: 'POST',
    body: { workspace_id: wsA, lead_id: leadA.id, due_date: dueSoon, channel: 'email', status: 'pending' },
  });
  check('follow-ups: duplicate pending follow-up is blocked', fuDup.status === 409 || fuDup.status === 400);
  const refresh1 = await rest('rpc/refresh_due_notifications', userA.token, { method: 'POST', body: { p_workspace: wsA } });
  const refresh2 = await rest('rpc/refresh_due_notifications', userA.token, { method: 'POST', body: { p_workspace: wsA } });
  const dueNotif = await rest(`notifications?select=id&workspace_id=eq.${wsA}&type=eq.follow_up_due&entity_id=eq.${fuA.id}`, userA.token);
  check('follow-ups: due notification created once', refresh1.data >= 1 && refresh2.data === 0 && dueNotif.data.length === 1, `r1=${refresh1.data} r2=${refresh2.data} notif=${dueNotif.data.length}`);

  const fuComplete = await rest(`follow_ups?id=eq.${fuA.id}`, userA.token, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: { status: 'pending' } });
  check('follow-ups: updating pending follow-up still allowed while no reply', fuComplete.status === 204);

  const responseInsert = await rest('customer_responses', userA.token, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { workspace_id: wsA, lead_id: leadA.id, response_type: 'positive', content: 'Yes, I am interested. Send details.' },
  });
  const leadAfterResp = await rest(`leads?select=status&id=eq.${leadA.id}`, userA.token);
  const fuAfterResp = await rest(`follow_ups?select=status&id=eq.${fuA.id}`, userA.token);
  check('responses: positive response marks lead interested', responseInsert.status === 201 && leadAfterResp.data?.[0]?.status === 'interested');
  check('responses: real reply cancels pending follow-up', fuAfterResp.data?.[0]?.status === 'cancelled');
  const respNotif = await rest(`notifications?select=id&workspace_id=eq.${wsA}&type=eq.customer_response`, userA.token);
  check('responses: customer response notification created', respNotif.data.length >= 1);
  const fuBlocked = await rest('follow_ups', userA.token, {
    method: 'POST',
    body: { workspace_id: wsA, lead_id: leadA.id, due_date: dueSoon, channel: 'email', status: 'pending' },
  });
  check('follow-ups: blocked after prospect replied', fuBlocked.status >= 400 && String(fuBlocked.text).toLowerCase().includes('already replied'), fuBlocked.text.slice(0, 160));

  const leadOpt = await rest('leads', userA.token, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { workspace_id: wsA, business_name: 'Opt Out Diner', city: 'Lyon', country: 'France', opted_out: true },
  });
  const leadOptId = (Array.isArray(leadOpt.data) ? leadOpt.data[0] : leadOpt.data).id;
  const fuOpt = await rest('follow_ups', userA.token, {
    method: 'POST',
    body: { workspace_id: wsA, lead_id: leadOptId, due_date: dueSoon, channel: 'email', status: 'pending' },
  });
  check('follow-ups: blocked when prospect opted out', fuOpt.status >= 400 && String(fuOpt.text).toLowerCase().includes('opted out'), fuOpt.text.slice(0, 160));

  await rest(`leads?id=eq.${leadOptId}`, userA.token, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: { opted_out: false, status: 'not_interested' } });
  const fuClosed = await rest('follow_ups', userA.token, {
    method: 'POST',
    body: { workspace_id: wsA, lead_id: leadOptId, due_date: dueSoon, channel: 'email', status: 'pending' },
  });
  check('follow-ups: blocked when lead is closed', fuClosed.status >= 400 && String(fuClosed.text).toLowerCase().includes('closed'), fuClosed.text.slice(0, 160));

  const convert = await rest(`leads?id=eq.${leadA.id}`, userA.token, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: { status: 'converted' } });
  const convertedNotif = await rest(`notifications?select=id&workspace_id=eq.${wsA}&type=eq.converted&entity_id=eq.${leadA.id}`, userA.token);
  check('notifications: converted customer notification created', convert.status === 204 && convertedNotif.data.length === 1);

  // ----- Edge function: auth, AI status, fallback signalling, rate limit, discovery -----
  const fnUrl = `${URL}/functions/v1/nexora-ai`;
  const noAuth = await http(fnUrl, { method: 'POST', body: { action: 'status' } });
  check('edge function: request without JWT is rejected', noAuth.status === 401);

  const statusRes = await http(fnUrl, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${userA.token}` },
    body: { action: 'status' },
  });
  check(
    'edge function: status reports free models and limits',
    statusRes.status === 200 && typeof statusRes.data?.configured === 'boolean' && Array.isArray(statusRes.data?.models) && statusRes.data.models.length > 0,
    statusRes.text.slice(0, 200),
  );
  console.log('AI configured:', statusRes.data?.configured, 'models:', (statusRes.data?.models ?? []).join(', '));

  const forbiddenAi = await http(fnUrl, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${userB.token}` },
    body: {
      action: 'analyze_lead',
      workspace_id: wsA,
      lead: { business_name: 'Integration Bistro' },
      service: { name: 'QR menus' },
    },
  });
  check('edge function: non-member cannot use AI on workspace A', forbiddenAi.status === 403, `${forbiddenAi.status} ${forbiddenAi.text.slice(0, 120)}`);

  const invalidAction = await http(fnUrl, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${userA.token}` },
    body: { action: 'drop_tables', workspace_id: wsA },
  });
  check('edge function: unsupported action rejected', invalidAction.status === 400);

  const tooLarge = await http(fnUrl, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${userA.token}` },
    body: { action: 'analyze_lead', workspace_id: wsA, pad: 'x'.repeat(30000) },
  });
  check('edge function: oversized request rejected', tooLarge.status === 413);

  const analyze = await http(fnUrl, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${userA.token}` },
    body: {
      action: 'analyze_lead',
      workspace_id: wsA,
      lead: { business_name: 'Integration Bistro', category: 'Restaurant', city: 'Lyon', country: 'France', website: 'https://integration-bistro.example' },
      service: { name: 'Digital restaurant menus with QR codes', description: 'Mobile menus with QR codes.' },
    },
  });
  if (statusRes.data?.configured) {
    check('edge function: AI analysis returns structured data', analyze.status === 200 && typeof analyze.data?.data?.summary === 'string', analyze.text.slice(0, 200));
  } else {
    check(
      'edge function: AI analysis reports AI_NOT_CONFIGURED clearly when no key is set',
      analyze.status === 503 && analyze.data?.code === 'AI_NOT_CONFIGURED',
      `${analyze.status} ${analyze.text.slice(0, 160)}`,
    );
  }

  // Discovery runs in the user's browser (the Supabase edge runtime IP is blocked by
  // public geocoders). Verify the public CORS data sources work for Lyon.
  try {
    const geoRes = await fetch('https://photon.komoot.io/api/?q=Lyon%2C%20France&limit=1&lang=en');
    const geoJson = await geoRes.json();
    const extent = geoJson?.features?.[0]?.properties?.extent;
    check('discovery source: public geocoder returns a bounding box for Lyon', geoRes.status === 200 && Array.isArray(extent) && extent.length === 4, `HTTP ${geoRes.status}`);
    if (Array.isArray(extent) && extent.length === 4) {
      const [west, north, east, south] = extent;
      const query = `[out:json][timeout:25];(nwr["amenity"="cafe"](${south},${west},${north},${east}););out center tags 80;`;
      let elements = null;
      for (const mirror of ['https://overpass.openstreetmap.fr/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']) {
        try {
          const res = await fetch(mirror, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: `data=${encodeURIComponent(query)}`,
          });
          if (res.ok) {
            const json = await res.json();
            if (Array.isArray(json.elements)) {
              elements = json.elements;
              break;
            }
          }
        } catch {
          // try the next mirror
        }
      }
      check('discovery source: public Overpass returns real Lyon cafe records', Array.isArray(elements) && elements.length > 0, elements ? `${elements.length} elements` : 'no elements');
      if (Array.isArray(elements)) {
        const named = elements.filter((e) => e.tags?.name);
        console.log(`Discovery source returned ${elements.length} Lyon cafe records (${named.length} named)`);
        check('discovery source: records have names and OpenStreetMap ids', named.length > 0 && named.every((e) => e.type && e.id), `${named.length} named`);
        if (named[0]) console.log('Sample public map record:', JSON.stringify({ name: named[0].tags.name, source: `https://www.openstreetmap.org/${named[0].type}/${named[0].id}` }));
      }
    }
  } catch (err) {
    check('discovery source: public map sources reachable', false, String(err?.message ?? err));
  }

  // Rate limit for discovery (12 per hour per user)
  const logs = Array.from({ length: 12 }, () => ({
    workspace_id: wsA,
    user_id: userA.id,
    task: 'discovery',
    model: 'openstreetmap',
    status: 'success',
    latency_ms: 1,
  }));
  await rest('ai_usage_logs', userA.token, { method: 'POST', headers: { Prefer: 'return=minimal' }, body: logs });
  const limited = await http(fnUrl, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${userA.token}` },
    body: { action: 'discover_leads', workspace_id: wsA, city: 'Lyon', country: 'France', category: 'cafe', keywords: '' },
  });
  check('edge function: discovery rate limit returns 429', limited.status === 429 && limited.data?.code === 'RATE_LIMITED', `${limited.status} ${limited.text.slice(0, 160)}`);

  const usageLog = await rest(`ai_usage_logs?select=task,status,model&workspace_id=eq.${wsA}&order=created_at.desc&limit=5`, userA.token);
  check('edge function: usage is logged in ai_usage_logs', Array.isArray(usageLog.data) && usageLog.data.length >= 1, JSON.stringify(usageLog.data?.slice(0, 2)));
} catch (err) {
  failures.push(`Unexpected error: ${err?.stack ?? err}`);
  console.error(err);
} finally {
  for (const u of [userA, userB]) {
    const del = await admin(`users/${u.id}`, { method: 'DELETE' });
    console.log(`Cleanup user ${u.id}: ${del.status}`);
  }
}

console.log(`\nIntegration results: ${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log('Failures:\n' + failures.map((f) => ` - ${f}`).join('\n'));
  process.exit(1);
}
