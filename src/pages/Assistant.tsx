import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Bot, Send, Trash2, Sparkles, CheckCircle2, XCircle, Database, MessageSquareText, Pencil, Copy, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { askAssistant, type AssistantAction } from '../lib/ai';
import { formatDateTime, initials } from '../lib/format';
import { Notice, Spinner } from '../components/ui';
import { logAudit, logClientActivity, pushNotification } from '../lib/audit';
import { scoreLead } from '../lib/scoring';
import { discoverPublicLeads } from '../lib/discovery';
import { errorMessage, validateLeadInput, validateMessageInput } from '../lib/validation';

type ActionStatus = 'none' | 'pending' | 'processing' | 'completed' | 'dismissed';


function isExplicitConfirmation(value: string): boolean {
  const normalized = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[،,.!?؟؛:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const exact = new Set([
    'yes', 'y', 'yeah', 'yep', 'yes please', 'confirm', 'confirmed', 'start',
    'start now', 'go ahead', 'do it', 'proceed', 'run it', "let's go",
    'oui', 'oui vas y', "d'accord", 'confirme', 'lance',
    'نعم', 'اي', 'إي', 'اه', 'آه', 'ايوه', 'أيوة', 'ايوا', 'موافق', 'موافقة',
    'أكد', 'اكد', 'أكد', 'ابدا', 'ابدأ', 'بدا', 'انطلق', 'نفذ', 'نفّذ',
    'بدا دابا', 'ابدا دابا', 'ابدأ دابا', 'نعم ابدا', 'نعم ابدأ',
    'نعم ابدا دابا', 'نعم ابدأ دابا', 'يلا', 'توكل', 'كمل', 'كمل دابا',
  ]);
  if (exact.has(normalized)) return true;
  return /^(نعم|ايوه|أيوة|ايوا|موافق|واخا|حاضر)\s+(ابدا|ابدأ|بدا|انطلق|نفذ|نفّذ|كمل)(\s+دابا)?$/.test(normalized)
    || /^(yes|yeah|yep|oui)\s+(start|proceed|go ahead|lance)(\s+now)?$/.test(normalized);
}

function inferPendingSearchAction(message: ChatMessage): AssistantAction | null {
  if (message.role !== 'assistant' || message.action) return null;
  if (['completed', 'dismissed', 'processing'].includes(message.action_status || '')) return null;
  const content = message.content;
  if (!/(?:سأقترح|أقترح|propose|search proposal)/i.test(content)) return null;
  if (!/(?:ينتظر تأكيد|تأكيدك النهائي|awaiting.{0,30}confirm)/i.test(content)) return null;
  const match = content.match(/(?:عملاء محتملين في|prospects in)\\s*([^()]+?)\\s*\\(category:\\s*([a-z_]+)/i);
  if (!match) return null;
  const location = match[1].trim().split(/[،,]/).map((part) => part.trim()).filter(Boolean);
  if (location.length < 2) return null;
  const category = match[2].toLowerCase();
  const allowed = ['all', 'food', 'restaurant', 'cafe', 'fast_food', 'bakery', 'bar', 'ice_cream', 'other'];
  if (!allowed.includes(category)) return null;
  const target = content.match(/target_type:\\s*([^)]+)/i)?.[1]?.trim() || 'Local businesses needing digital services';
  return {
    type: 'search_public_leads',
    city: location[0],
    country: location.slice(1).join(', '),
    category,
    keywords: '',
    target_type: target.toLowerCase() === 'business' ? 'Local businesses needing digital services' : target,
  };
}

function renderInlineMarkdown(value: string): React.ReactNode[] {
  const tokenPattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g;
  return value.split(tokenPattern).filter(Boolean).map((token, index) => {
    if (token.startsWith('**') && token.endsWith('**')) return <strong key={index}>{token.slice(2, -2)}</strong>;
    if (token.startsWith('*') && token.endsWith('*')) return <em key={index}>{token.slice(1, -1)}</em>;
    if (token.startsWith('`') && token.endsWith('`')) return <code key={index}>{token.slice(1, -1)}</code>;
    const link = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    if (link) return <a key={index} href={link[2]} target="_blank" rel="noreferrer">{link[1]}</a>;
    return <span key={index}>{token}</span>;
  });
}

function AssistantFormattedContent({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let code: string[] = [];
  let inCode = false;
  let codeLanguage = '';

  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push(<p key={`p-${blocks.length}`}>{paragraph.map((line, i) => <span key={i}>{i > 0 ? <br /> : null}{renderInlineMarkdown(line)}</span>)}</p>);
    paragraph = [];
  };
  const flushList = () => {
    if (!list.length) return;
    blocks.push(<ul key={`ul-${blocks.length}`}>{list.map((item, i) => <li key={i}>{renderInlineMarkdown(item)}</li>)}</ul>);
    list = [];
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCode) {
        blocks.push(<pre key={`code-${blocks.length}`} data-language={codeLanguage}><code>{code.join('\n')}</code></pre>);
        code = [];
        codeLanguage = '';
        inCode = false;
      } else {
        flushParagraph();
        flushList();
        inCode = true;
        codeLanguage = line.trim().slice(3).trim();
      }
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    const bullet = line.match(/^\s*(?:[-*•])\s+(.+)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (bullet || numbered) {
      flushParagraph();
      list.push((bullet || numbered)?.[1] ?? line);
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    flushList();
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      const text = renderInlineMarkdown(heading[2]);
      const key = `h-${blocks.length}`;
      if (heading[1].length === 1) blocks.push(<h3 key={key}>{text}</h3>);
      else if (heading[1].length === 2) blocks.push(<h4 key={key}>{text}</h4>);
      else blocks.push(<strong className="assistant-rich-subheading" key={key}>{text}</strong>);
      continue;
    }
    paragraph.push(line);
  }
  if (inCode) blocks.push(<pre key={`code-${blocks.length}`} data-language={codeLanguage}><code>{code.join('\n')}</code></pre>);
  flushParagraph();
  flushList();
  return <div className="assistant-rich-content" dir="auto">{blocks}</div>;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model: string;
  created_at: string;
  action?: AssistantAction | null;
  action_status?: ActionStatus;
}

const SUGGESTIONS = [
  'Help me organize my sales pipeline.',
  'Create a lead for a restaurant in Marrakesh.',
  'Prepare a polite email draft for one of my leads.',
];

function actionTitle(action: AssistantAction): string {
  if (action.type === 'search_public_leads') return 'Search public businesses';
  if (action.type === 'create_lead') return 'Create a new lead';
  if (action.type === 'update_lead') return 'Update lead information';
  return 'Prepare an outreach draft';
}

function actionDescription(action: AssistantAction): string {
  if (action.type === 'search_public_leads') return `${action.city}, ${action.country} · ${action.category === 'all' ? 'All business categories' : action.category} · Public OpenStreetMap search`;
  if (action.type === 'create_lead') {
    return [action.lead.business_name, action.lead.category, action.lead.city, action.lead.country].filter(Boolean).join(' · ');
  }
  if (action.type === 'update_lead') {
    return `Lead ID: ${action.lead_id} · Fields: ${Object.keys(action.updates).join(', ')}`;
  }
  return `${action.channel.toUpperCase()} · ${action.lead_id} · ${action.subject || 'No subject'}`;
}

export default function Assistant() {
  const { workspace, user } = useAuth();
  const { toast } = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState('');
  const threadRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (!workspace || !user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const { data, error: loadError } = await supabase
        .from('assistant_messages')
        .select('id, role, content, model, created_at, action, action_status')
        .eq('workspace_id', workspace.id)
        .eq('user_id', user.id)
        .order('created_at', { ascending: true })
        .limit(200);
      if (loadError) throw loadError;
      setMessages((data as ChatMessage[]) ?? []);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [workspace, user]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    thread.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' });
  }, [messages, sending]);

  const sendMessage = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text || sending || !workspace || !user) return;
    setError('');

    const localId = `local-${Date.now()}`;
    const userMessage: ChatMessage = {
      id: localId,
      role: 'user',
      content: text,
      model: '',
      created_at: new Date().toISOString(),
      action_status: 'none',
    };
    const latestProposal = [...messages].reverse().find((m) =>
      m.role === 'assistant' && (
        (Boolean(m.action) && m.action_status === 'pending') ||
        (!m.action && Boolean(inferPendingSearchAction(m)))
      )
    ) ?? null;
    const inferredAction = latestProposal ? inferPendingSearchAction(latestProposal) : null;
    const pendingActionMessage: ChatMessage | null = latestProposal
      ? { ...latestProposal, action: latestProposal.action ?? inferredAction, action_status: latestProposal.action ? latestProposal.action_status : 'pending' }
      : null;
    const confirmsPendingAction = Boolean(pendingActionMessage?.action && isExplicitConfirmation(text));
    const history = [...messages, userMessage]
      .filter((m) => m.content.trim().length > 0)
      .slice(-20)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setSending(true);

    try {
      const { data: savedUser, error: saveUserError } = await supabase
        .from('assistant_messages')
        .insert({ workspace_id: workspace.id, user_id: user.id, role: 'user', content: text })
        .select('id, role, content, model, created_at, action, action_status')
        .single();
      if (saveUserError) throw saveUserError;
      setMessages((prev) => prev.map((m) => (m.id === localId ? (savedUser as ChatMessage) : m)));

      // A clear natural-language confirmation executes the latest pending proposal
      // directly. It must not be sent back to the model as a brand-new request.
      if (confirmsPendingAction && pendingActionMessage?.action) {
        // Some smaller models describe a proposal correctly but omit its JSON action.
        // Recover only the explicit public-search proposal text, persist it, then run it.
        if (latestProposal && !latestProposal.action) {
          const { error: recoverError } = await supabase.from('assistant_messages')
            .update({ action: pendingActionMessage.action, action_status: 'pending' })
            .eq('id', latestProposal.id)
            .eq('workspace_id', workspace.id)
            .eq('user_id', user.id);
          if (recoverError) throw recoverError;
          setMessages((prev) => prev.map((m) => m.id === latestProposal.id
            ? { ...m, action: pendingActionMessage.action, action_status: 'pending' }
            : m));
        }
        toast('Confirmation received. Starting the approved action...');
        await confirmAction(pendingActionMessage, false);
        return;
      }

      const res = await askAssistant(workspace.id, history);
      if (!res.ok) {
        setError(res.error || 'RUVANTIR AI could not answer right now.');
        return;
      }
      const reply = (res.data?.reply ?? '').trim();
      if (!reply) {
        setError('RUVANTIR AI returned an empty answer. Try again.');
        return;
      }
      const action = res.data?.action ?? null;
      const replyLocalId = `local-ai-${Date.now()}`;
      const assistantMessage: ChatMessage = {
        id: replyLocalId,
        role: 'assistant',
        content: reply,
        model: res.raw?.model || res.model || '',
        created_at: new Date().toISOString(),
        action,
        action_status: action ? 'pending' : 'none',
      };
      setMessages((prev) => [...prev, assistantMessage]);

      const { data: savedAi, error: saveAiError } = await supabase
        .from('assistant_messages')
        .insert({
          workspace_id: workspace.id,
          user_id: user.id,
          role: 'assistant',
          content: reply,
          model: assistantMessage.model,
          action: action ?? null,
          action_status: action ? 'pending' : 'none',
        })
        .select('id, role, content, model, created_at, action, action_status')
        .single();
      if (saveAiError) throw saveAiError;
      setMessages((prev) => prev.map((m) => (m.id === replyLocalId ? (savedAi as ChatMessage) : m)));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const copyMessage = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      toast('Message copied.');
    } catch {
      toast('Could not copy this message on this browser.', 'error');
    }
  };

  const retryMessage = async (message: ChatMessage) => {
    if (!workspace || !user || sending) return;
    const messageIndex = messages.findIndex((item) => item.id === message.id);
    const previousUser = messages.slice(0, messageIndex).map((item, index) => ({ item, index })).reverse()
      .find(({ item }) => item.role === 'user');
    if (!previousUser) return;
    const history = messages.slice(0, previousUser.index + 1)
      .filter((item) => item.content.trim())
      .slice(-20)
      .map((item) => ({ role: item.role, content: item.content }));
    setError('');
    setSending(true);
    try {
      const res = await askAssistant(workspace.id, history);
      if (!res.ok) throw new Error(res.error || 'RUVANTIR AI could not retry this answer.');
      const reply = (res.data?.reply ?? '').trim();
      if (!reply) throw new Error('RUVANTIR AI returned an empty answer. Try again.');
      const action = res.data?.action ?? null;
      const localId = `local-ai-retry-${Date.now()}`;
      const draft: ChatMessage = {
        id: localId,
        role: 'assistant',
        content: reply,
        model: res.raw?.model || res.model || '',
        created_at: new Date().toISOString(),
        action,
        action_status: action ? 'pending' : 'none',
      };
      setMessages((prev) => [...prev, draft]);
      const { data: saved, error: saveError } = await supabase
        .from('assistant_messages')
        .insert({
          workspace_id: workspace.id,
          user_id: user?.id,
          role: 'assistant',
          content: reply,
          model: draft.model,
          action: action ?? null,
          action_status: action ? 'pending' : 'none',
        })
        .select('id, role, content, model, created_at, action, action_status')
        .single();
      if (saveError) throw saveError;
      setMessages((prev) => prev.map((item) => item.id === localId ? (saved as ChatMessage) : item));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const finishAction = async (message: ChatMessage, status: ActionStatus) => {
    if (!workspace || !user) return;
    const { error: updateError } = await supabase
      .from('assistant_messages')
      .update({ action_status: status })
      .eq('id', message.id)
      .eq('workspace_id', workspace.id)
      .eq('user_id', user.id);
    if (updateError) throw updateError;
    setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, action_status: status } : m)));
  };

  const dismissAction = async (message: ChatMessage) => {
    if (!message.action || message.action_status !== 'pending') return;
    try {
      await finishAction(message, 'dismissed');
      toast('Action proposal dismissed.');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  async function confirmAction(message: ChatMessage, askForDialog = true) {
    if (!workspace || !user || !message.action || message.action_status !== 'pending') return;
    const action = message.action;
    if (askForDialog && !window.confirm(`Confirm: ${actionTitle(action)}?`)) return;

    try {
      const { data: claimed, error: claimError } = await supabase
        .from('assistant_messages')
        .update({ action_status: 'processing' })
        .eq('id', message.id)
        .eq('workspace_id', workspace.id)
        .eq('user_id', user.id)
        .eq('action_status', 'pending')
        .select('id')
        .maybeSingle();
      if (claimError) throw claimError;
      if (!claimed) {
        toast('This action has already been handled. Refresh the chat.', 'error');
        await load();
        return;
      }
      setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, action_status: 'processing' } : m)));

      if (action.type === 'search_public_leads') {
        const hourAgo = new Date(Date.now() - 3600_000).toISOString();
        const { count: searchesThisHour, error: usageError } = await supabase.from('ai_usage_logs')
          .select('id', { count: 'exact', head: true }).eq('workspace_id', workspace.id).eq('task', 'discovery').gte('created_at', hourAgo);
        if (usageError) throw usageError;
        if ((searchesThisHour ?? 0) >= 12) throw new Error('Discovery limit reached (12 searches per hour). Please try again later.');
        const started = Date.now();
        const discovery = await discoverPublicLeads({ city: action.city, country: action.country, category: action.category, targetType: action.target_type, keywords: action.keywords });
        await supabase.rpc('log_discovery_search', { p_workspace: workspace.id, p_status: 'success', p_latency_ms: Date.now() - started, p_error: '' });
        if (discovery.leads.length === 0) throw new Error(`The public search completed but found no matching named businesses in ${action.city}. Try a broader area or category.`);
        const { data: sourceRow, error: sourceError } = await supabase.from('lead_sources').select('id').eq('workspace_id', workspace.id).eq('name', 'OpenStreetMap').maybeSingle();
        if (sourceError) throw sourceError;
        const rows = discovery.leads.map((candidate) => ({
          ...candidate, workspace_id: workspace.id, source_id: sourceRow?.id ?? null, campaign_id: null,
          quality_score: scoreLead(candidate).score, verification_status: 'unverified', status: 'new',
        }));
        const { data: inserted, error: insertError } = await supabase.from('leads')
          .upsert(rows, { onConflict: 'workspace_id,dedupe_key', ignoreDuplicates: true }).select('id,business_name,category');
        if (insertError) throw insertError;
        const added = inserted?.length ?? 0;
        const duplicates = discovery.leads.length - added;
        const foundNames = discovery.leads.slice(0, 12).map((lead) => `${lead.business_name} (${lead.category})`);
        await logAudit(workspace.id, 'leads.discovered_by_assistant', 'lead', null, { city: action.city, country: action.country, found: discovery.leads.length, added, duplicates, source: discovery.source });
        const details = foundNames.map((name) => `• ${name}`).join('\n');
        const summary = `\n\nPublic search completed in ${discovery.geocoded}. Found ${discovery.leads.length} real OpenStreetMap records; added ${added} new unverified prospects to Leads; skipped ${duplicates} duplicates.\n${details}${discovery.leads.length > 12 ? `\n…and ${discovery.leads.length - 12} more. Open Leads to review them.` : ''}\n\nImportant: public map listings are unverified and do not prove a business needs a service. Review each prospect and verify its needs before outreach.`;
        const updatedContent = `${message.content}${summary}`;
        const { error: contentError } = await supabase.from('assistant_messages').update({ content: updatedContent }).eq('id', message.id).eq('workspace_id', workspace.id).eq('user_id', user.id);
        if (contentError) throw contentError;
        setMessages((prev) => prev.map((m) => m.id === message.id ? { ...m, content: updatedContent } : m));
        toast(`Search complete: ${added} new prospects added. Review them in Leads.`);
      } else if (action.type === 'create_lead') {
        const validation = validateLeadInput({ ...action.lead, verification_status: 'unverified' });
        if (!validation.ok) throw new Error(Object.values(validation.errors)[0] || 'Lead details are invalid.');
        const lead = validation.value;
        const score = scoreLead(lead).score;
        const { data, error: insertError } = await supabase
          .from('leads')
          .insert({
            workspace_id: workspace.id,
            ...lead,
            website: lead.website || null,
            email: lead.email || null,
            phone: lead.phone || null,
            whatsapp: lead.whatsapp || null,
            instagram_url: lead.instagram_url || null,
            facebook_url: lead.facebook_url || null,
            source_url: lead.source_url || null,
            verification_status: 'unverified',
            quality_score: score,
            status: 'new',
          })
          .select('id, business_name')
          .single();
        if (insertError) {
          if (insertError.code === '23505') throw new Error('A lead with this business name and location already exists in this workspace.');
          throw insertError;
        }
        await logAudit(workspace.id, 'lead.created_by_assistant', 'lead', data.id, { business_name: data.business_name });
        await pushNotification(workspace.id, 'new_lead', 'New lead added', `${data.business_name} was added by RUVANTIR AI after your confirmation.`, 'lead', data.id);
        toast(`Lead created: ${data.business_name}. It is marked as unverified.`);
      } else if (action.type === 'update_lead') {
        const { data: current, error: readError } = await supabase
          .from('leads')
          .select('*')
          .eq('id', action.lead_id)
          .eq('workspace_id', workspace.id)
          .maybeSingle();
        if (readError) throw readError;
        if (!current) throw new Error('The selected lead was not found in this workspace.');
        const validation = validateLeadInput({
          ...current,
          ...action.updates,
          verification_status: current.verification_status,
        });
        if (!validation.ok) throw new Error(Object.values(validation.errors)[0] || 'Updated lead details are invalid.');
        const lead = validation.value;
        const score = scoreLead(lead).score;
        const { error: updateError } = await supabase
          .from('leads')
          .update({
            ...lead,
            website: lead.website || null,
            email: lead.email || null,
            phone: lead.phone || null,
            whatsapp: lead.whatsapp || null,
            instagram_url: lead.instagram_url || null,
            facebook_url: lead.facebook_url || null,
            source_url: lead.source_url || null,
            verification_status: current.verification_status,
            quality_score: score,
          })
          .eq('id', action.lead_id)
          .eq('workspace_id', workspace.id);
        if (updateError) throw updateError;
        await logAudit(workspace.id, 'lead.updated_by_assistant', 'lead', action.lead_id, { fields: Object.keys(action.updates) });
        await logClientActivity(workspace.id, action.lead_id, 'updated', 'Lead details updated by RUVANTIR AI after user confirmation.', { fields: Object.keys(action.updates) });
        toast('Lead information updated.');
      } else if (action.type === 'create_message') {
        const { data: lead, error: leadError } = await supabase
          .from('leads')
          .select('id, business_name, opted_out, status')
          .eq('id', action.lead_id)
          .eq('workspace_id', workspace.id)
          .maybeSingle();
        if (leadError) throw leadError;
        if (!lead) throw new Error('The selected lead was not found in this workspace.');
        if (lead.opted_out) throw new Error('This lead opted out. No outreach draft can be created.');
        if (['converted', 'not_interested', 'archived'].includes(lead.status)) throw new Error('This lead is closed. No outreach draft can be created.');
        const validation = validateMessageInput({
          body: action.body,
          channel: action.channel,
          language: action.language,
          tone: action.tone,
        });
        if (Object.keys(validation).length > 0) throw new Error(Object.values(validation)[0]);
        const { data, error: insertError } = await supabase
          .from('outreach_messages')
          .insert({
            workspace_id: workspace.id,
            lead_id: action.lead_id,
            channel: action.channel,
            language: action.language,
            tone: action.tone,
            subject: action.channel === 'email' ? action.subject.trim() : '',
            body: action.body.trim(),
            status: 'pending_approval',
            generated_by: 'ai',
          })
          .select('id')
          .single();
        if (insertError) throw insertError;
        await logAudit(workspace.id, 'message.submitted_for_approval_by_assistant', 'message', data.id, { lead_id: action.lead_id, channel: action.channel });
        await logClientActivity(workspace.id, action.lead_id, 'message', `RUVANTIR AI prepared a ${action.channel} draft and added it to Approval Center. It has not been sent.`);
        toast('Draft added to Approval Center. It has not been sent.');
      }

      await finishAction(message, 'completed');
    } catch (err) {
      try {
        await finishAction(message, 'pending');
      } catch {
        // Keep the original action error visible.
      }
      toast(errorMessage(err), 'error');
      await load();
    }
  }

  const clearChat = async () => {
    if (!workspace || !user) return;
    if (!window.confirm('Clear your RUVANTIR AI chat history?')) return;
    const { error: err } = await supabase
      .from('assistant_messages')
      .delete()
      .eq('workspace_id', workspace.id)
      .eq('user_id', user.id);
    if (err) {
      toast('Could not clear the chat history.', 'error');
      return;
    }
    setMessages([]);
    setError('');
    toast('Chat history cleared.');
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage();
    }
  };

  return (
    <div className="page assistant-page">
      <header className="assistant-topbar">
        <div className="assistant-brand">
          <div className="assistant-brand-icon"><Bot size={21} /></div>
          <div>
            <h1>RUVANTIR AI</h1>
            <p>AI assistant for your business</p>
          </div>
        </div>
        <div className="assistant-top-actions">
          <span className="assistant-context-pill"><span className="assistant-status-dot" /> Workspace-aware</span>
          {messages.length > 0 ? (
            <button type="button" className="assistant-clear-btn" onClick={() => void clearChat()}>
              <Trash2 size={15} /> <span>Clear chat</span>
            </button>
          ) : null}
        </div>
      </header>

      <div className="assistant-safety-note">
        <span className="assistant-note-icon"><CheckCircle2 size={15} /></span>
        <span>AI suggestions only. You approve every lead change and outreach draft before it is saved. Nothing is sent automatically.</span>
      </div>

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <section className="assistant-shell">
        {loading ? (
          <div className="assistant-loading"><Spinner label="Loading your conversation…" /></div>
        ) : (
          <div ref={threadRef} className="assistant-thread" aria-live="polite">
            {messages.length === 0 && !sending ? (
              <div className="assistant-welcome">
                <div className="assistant-welcome-icon"><Sparkles size={25} /></div>
                <span className="assistant-eyebrow">RUVANTIR AI</span>
                <h2>What can I help you with?</h2>
                <p>Ask anything about your sales workflow, find new prospects, or turn an idea into a clear next step.</p>
                <div className="assistant-prompt-grid">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" className="assistant-prompt-card" onClick={() => setInput(s)}>
                      <span>{s}</span><span className="assistant-prompt-arrow">↗</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {messages.map((m) => (
              <article key={m.id} className={`assistant-message-row assistant-message-row-${m.role}`}>
                <div className={`assistant-message-avatar assistant-message-avatar-${m.role}`}>
                  {m.role === 'assistant' ? <Bot size={17} /> : initials(user?.email || 'You')}
                </div>
                <div className="assistant-message-main">
                  <div className="assistant-message-heading">
                    <strong>{m.role === 'user' ? 'You' : 'RUVANTIR AI'}</strong>
                    {m.model ? <span>{m.model}</span> : null}
                    <time>{formatDateTime(m.created_at)}</time>
                  </div>
                  <div dir="auto" className="assistant-message-content">{m.role === 'assistant' ? <AssistantFormattedContent content={m.content} /> : m.content}</div>
                  <div className="assistant-message-tools">
                    <button type="button" className="chat-tool-btn" aria-label="Copy message" title="Copy message" onClick={() => void copyMessage(m.content)}>
                      <Copy size={14} />
                    </button>
                    {m.role === 'assistant' ? (
                      <button type="button" className="chat-tool-btn" aria-label="Regenerate answer" title="Regenerate answer" disabled={sending} onClick={() => void retryMessage(m)}>
                        <RefreshCw size={14} />
                      </button>
                    ) : null}
                  </div>

                  {m.role === 'assistant' && m.action ? (
                    <div className="card assistant-action">
                      <div className="card-head">
                        <h3>
                          {m.action.type === 'search_public_leads' ? <Sparkles size={16} /> : m.action.type === 'create_lead' ? <Database size={16} /> : m.action.type === 'update_lead' ? <Pencil size={16} /> : <MessageSquareText size={16} />}
                          {' '}{actionTitle(m.action)}
                        </h3>
                        <span className="muted small">
                          {m.action_status === 'completed' ? 'Completed' : m.action_status === 'dismissed' ? 'Dismissed' : m.action_status === 'processing' ? 'Processing…' : 'Awaiting your confirmation'}
                        </span>
                      </div>
                      <p className="muted small">{actionDescription(m.action)}</p>
                      {m.action.type === 'search_public_leads' ? (
                        <p className="muted small">After confirmation, searches public OpenStreetMap business listings and adds matching results as unverified leads. No one is contacted.</p>
                      ) : m.action.type === 'create_message' ? (
                        <>
                          {m.action.subject ? <strong>{m.action.subject}</strong> : null}
                          <p className="pre-line" dir="auto">{m.action.body}</p>
                          <p className="muted small">This creates a pending draft only. It does not send a message or approve it.</p>
                        </>
                      ) : m.action.type === 'create_lead' ? (
                        <>
                          <div className="assistant-action-preview">
                            {Object.entries(m.action.lead).filter(([, value]) => value.trim()).map(([key, value]) => (
                              <p key={key}><strong>{key.replaceAll('_', ' ')}:</strong> {value}</p>
                            ))}
                            <p><strong>Verification:</strong> Unverified</p>
                            <p><strong>Status:</strong> New</p>
                          </div>
                          <p className="muted small">Check every detail. The record will be saved as New and Unverified.</p>
                        </>
                      ) : (
                        <>
                          <div className="assistant-action-preview">
                            {Object.entries(m.action.updates).map(([key, value]) => (
                              <p key={key}><strong>{key.replaceAll('_', ' ')}:</strong> {value || '(clear this field)'}</p>
                            ))}
                          </div>
                          <p className="muted small">Only the listed lead details will be changed. Sensitive status and opt-out settings cannot be changed here.</p>
                        </>
                      )}
                      {m.action_status === 'pending' ? (
                        <div className="row gap wrap">
                          <button type="button" className="btn btn-primary btn-sm" onClick={() => void confirmAction(m)}>
                            <CheckCircle2 size={15} /> Confirm action
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void dismissAction(m)}>
                            <XCircle size={15} /> Dismiss
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </article>
            ))}

            {sending ? (
              <div className="assistant-message-row assistant-message-row-assistant">
                <div className="assistant-message-avatar assistant-message-avatar-assistant"><Bot size={17} /></div>
                <div className="assistant-message-main">
                  <div className="assistant-message-heading"><strong>RUVANTIR AI</strong><span>Thinking</span></div>
                  <div className="assistant-thinking"><span /><span /><span /></div>
                </div>
              </div>
            ) : null}
          </div>
        )}

        <div className="assistant-composer-area">
          <form className="assistant-composer" onSubmit={(e) => void sendMessage(e)}>
            <textarea
              id="assistant-input"
              aria-label="Message RUVANTIR AI"
              rows={1}
              dir="auto"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onComposerKeyDown}
              placeholder="Message RUVANTIR AI"
              disabled={sending || loading}
              maxLength={4000}
            />
            <button type="submit" className="assistant-send-btn" aria-label="Send message" disabled={sending || loading || !input.trim()}>
              <Send size={18} />
            </button>
          </form>
          <div className="assistant-composer-caption">
            <span>Enter to send · Shift + Enter for a new line</span>
            <span>RUVANTIR AI can make mistakes. Verify important information.</span>
          </div>
        </div>
      </section>
    </div>
  );
}
