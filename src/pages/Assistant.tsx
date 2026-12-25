import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Bot, Send, Trash2, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { supabase } from '../lib/supabase';
import { askAssistant } from '../lib/ai';
import { formatDateTime } from '../lib/format';
import { Notice, PageHeader, Spinner } from '../components/ui';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model: string;
  created_at: string;
}

const SUGGESTIONS = [
  'Write a short, polite follow-up for a restaurant lead.',
  'What should I check before sending an offer?',
  'How do I use the Approval Center safely?',
];

export default function Assistant() {
  const { workspace, user } = useAuth();
  const { toast } = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (!workspace || !user) return;
    setLoading(true);
    const { data } = await supabase
      .from('assistant_messages')
      .select('id, role, content, model, created_at')
      .eq('workspace_id', workspace.id)
      .eq('user_id', user.id)
      .order('created_at', { ascending: true })
      .limit(200);
    setMessages((data as ChatMessage[]) ?? []);
    setLoading(false);
  }, [workspace, user]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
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
    };
    const history = [...messages, userMessage]
      .filter((m) => m.content.trim().length > 0)
      .slice(-20)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setSending(true);

    const { data: savedUser } = await supabase
      .from('assistant_messages')
      .insert({ workspace_id: workspace.id, user_id: user.id, role: 'user', content: text })
      .select('id, role, content, model, created_at')
      .single();
    if (savedUser) {
      setMessages((prev) => prev.map((m) => (m.id === localId ? (savedUser as ChatMessage) : m)));
    }

    try {
      const res = await askAssistant(workspace.id, history);
      if (!res.ok) {
        setError(res.error || 'The AI assistant could not answer right now.');
        return;
      }
      const reply = (res.data?.reply ?? '').trim();
      if (!reply) {
        setError('The AI assistant returned an empty answer. Try again.');
        return;
      }
      const model = res.raw?.model || res.model || '';
      const replyLocalId = `local-ai-${Date.now()}`;
      const assistantMessage: ChatMessage = {
        id: replyLocalId,
        role: 'assistant',
        content: reply,
        model,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMessage]);
      const { data: savedAi } = await supabase
        .from('assistant_messages')
        .insert({ workspace_id: workspace.id, user_id: user.id, role: 'assistant', content: reply, model })
        .select('id, role, content, model, created_at')
        .single();
      if (savedAi) {
        setMessages((prev) => prev.map((m) => (m.id === replyLocalId ? (savedAi as ChatMessage) : m)));
      }
    } catch {
      setError('Could not reach the assistant service. Check your connection and try again.');
    } finally {
      setSending(false);
    }
  };

  const clearChat = async () => {
    if (!workspace || !user) return;
    if (!window.confirm('Clear your assistant chat history?')) return;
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
    <div className="page">
      <PageHeader
        title="AI Assistant"
        subtitle="An independent chat assistant that uses the configured free models. Your Sales tools stay separate."
        actions={
          messages.length > 0 ? (
            <button type="button" className="btn btn-ghost" onClick={() => void clearChat()}>
              <Trash2 size={16} /> Clear chat
            </button>
          ) : null
        }
      />

      <Notice tone="info">
        The assistant only writes text. It cannot send messages, create leads or approve anything. Use the Sales sections for real actions, and keep human approval for every send.
      </Notice>

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <section className="card assistant-chat">
        {loading ? (
          <Spinner label="Loading your chat…" />
        ) : (
          <div className="assistant-messages" aria-live="polite">
            {messages.length === 0 && !sending ? (
              <div className="assistant-empty">
                <div className="empty-icon"><Bot size={22} /></div>
                <h3>Start a conversation</h3>
                <p className="muted small">Ask about sales, messages, offers or any general question. Replies come from the configured free AI models. If OpenRouter is busy, a free backup provider is used.</p>
                <div className="chat-suggestions">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" className="chat-suggestion" onClick={() => setInput(s)}>
                      <Sparkles size={13} /> {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {messages.map((m) => (
              <article key={m.id} className={`chat-msg chat-msg-${m.role}`}>
                <div dir="auto" className="chat-msg-content">{m.content}</div>
                <span className="chat-msg-meta">
                  {m.role === 'user' ? 'You' : 'AI Assistant'}
                  {m.model ? ` · ${m.model}` : ''} · {formatDateTime(m.created_at)}
                </span>
              </article>
            ))}

            {sending ? (
              <div className="chat-msg chat-msg-assistant chat-msg-pending">
                <span className="chat-typing"><Spinner label="Thinking with free models…" /></span>
              </div>
            ) : null}
            <div ref={endRef} />
          </div>
        )}

        <form className="chat-composer" onSubmit={(e) => void sendMessage(e)}>
          <textarea
            id="assistant-input"
            aria-label="Message the AI assistant"
            rows={2}
            dir="auto"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onComposerKeyDown}
            placeholder="Write your question… (Enter to send, Shift+Enter for a new line)"
            disabled={sending || loading}
            maxLength={4000}
          />
          <button type="submit" className="btn btn-primary" disabled={sending || loading || !input.trim()}>
            <Send size={16} /> {sending ? 'Sending…' : 'Send'}
          </button>
        </form>
        <p className="muted small">History is saved per user in this workspace. Requests count toward the daily AI limit in Settings.</p>
      </section>
    </div>
  );
}
