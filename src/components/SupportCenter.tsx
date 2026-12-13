import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Headphones,
  Send,
  CheckCircle2,
  UserCheck,
  Clock,
  KeyRound,
  ArrowLeft,
  ShieldCheck,
  Lock,
} from 'lucide-react';
import {
  apiFetch,
  formatDateTimeBn,
  getCustomerToken,
  getGuestSupportId,
  setGuestSupportId,
} from '../api.ts';
import { SupportMessage, SupportTicket } from '../types.ts';

interface SupportCenterProps {
  mode?: 'customer' | 'guest' | 'guest_reset';
  initialSubMode?: 'ai' | 'agent' | 'password';
  hidePasswordResetTab?: boolean;
  quickTopics?: string[];
  defaultPhone?: string;
  onBackToLogin?: (prefillPhone?: string) => void;
}

type SupportViewMode = 'chat' | 'password';

const DEFAULT_QUICK_TOPICS = ['বিকাশ / নগদ পেমেন্ট নিয়ম', '২৪ ঘণ্টা লভ্যাংশ নিয়ম'];

const TICKET_STATUS_LABEL: Record<string, string> = {
  ai_active: 'সক্রিয় AI সহায়তা',
  new_request: 'নতুন অনুরোধ',
  agent_requested: 'অপেক্ষমাণ (এজেন্ট)',
  agent_active: 'এজেন্ট উত্তর দিয়েছেন',
  waiting_member: 'সদস্যের উত্তর প্রয়োজন',
  resolution_proposed: 'সমাধান প্রস্তাবিত',
  resolved: 'সমাধান হয়েছে',
};

function parseQuickTopicsSetting(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    const clean = raw.map((x) => String(x || '').trim()).filter(Boolean);
    return clean.length > 0 ? clean : DEFAULT_QUICK_TOPICS;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const clean = parsed.map((x) => String(x || '').trim()).filter(Boolean);
        return clean.length > 0 ? clean : DEFAULT_QUICK_TOPICS;
      }
    } catch {
      const split = raw
        .split(/[\n,]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (split.length > 0) return split;
    }
  }
  return DEFAULT_QUICK_TOPICS;
}

export function SupportCenter({
  mode = 'customer',
  initialSubMode,
  hidePasswordResetTab = false,
  quickTopics: quickTopicsProp,
  defaultPhone = '',
  onBackToLogin,
}: SupportCenterProps) {
  const isGuest = mode !== 'customer';
  const [viewMode, setViewMode] = useState<SupportViewMode>(
    !hidePasswordResetTab && (initialSubMode === 'password' || mode === 'guest_reset')
      ? 'password'
      : 'chat'
  );

  // Unified Live Chat state (Single private thread per member/guest across AI & Agent)
  const [ticket, setTicket] = useState<SupportTicket | null>(null);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [liveQuickTopics, setLiveQuickTopics] = useState<string[]>(DEFAULT_QUICK_TOPICS);
  const [liveSupportEnabled, setLiveSupportEnabled] = useState(true);
  const [guestPhoneInput, setGuestPhoneInput] = useState(defaultPhone);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const streamingRef = useRef(false);

  // 8-Step Admin-Issued OTP Password Reset Wizard State (ZERO SMS OTP)
  const [resetStep, setResetStep] = useState<number>(2);
  const [resetPhone, setResetPhone] = useState(defaultPhone);
  const [memberCheckInfo, setMemberCheckInfo] = useState<{
    memberCode: string;
    memberHint: string;
    hasActiveOtp: boolean;
    message: string;
  } | null>(null);
  const [otpRequestedToAgent, setOtpRequestedToAgent] = useState(false);
  const [adminOtpInput, setAdminOtpInput] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState('');
  const [resetDoneMsg, setResetDoneMsg] = useState('');

  async function loadTicket() {
    if (streamingRef.current) return;
    try {
      const endpoint = isGuest ? '/api/support/guest/ticket' : '/api/support/ticket';
      const data = await apiFetch<{
        ticket: SupportTicket;
        messages: SupportMessage[];
      }>(endpoint, {}, isGuest ? null : undefined);
      if (streamingRef.current) return;
      setTicket(data.ticket);
      setMessages(data.messages);

      if (!isGuest && (data.ticket?.unread_for_member || 0) > 0 && viewMode !== 'password') {
        apiFetch('/api/support/read', { method: 'POST' }, undefined).catch(() => {});
      }
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function loadQuickTopics() {
    try {
      const cfg = await apiFetch<{ settings: Record<string, string> }>('/api/config/live', {}, null);
      setLiveSupportEnabled(cfg.settings?.live_support_enabled !== 'false');
      if (quickTopicsProp && quickTopicsProp.length > 0) {
        setLiveQuickTopics(quickTopicsProp);
      } else {
        setLiveQuickTopics(parseQuickTopicsSetting(cfg.settings?.support_quick_topics));
      }
    } catch {
      if (quickTopicsProp && quickTopicsProp.length > 0) {
        setLiveQuickTopics(quickTopicsProp);
      }
    }
  }

  useEffect(() => {
    loadTicket();
    loadQuickTopics();
    const timer = setInterval(() => {
      loadTicket();
      loadQuickTopics();
    }, 2500);
    return () => clearInterval(timer);
  }, [isGuest]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, messages[messages.length - 1]?.content, viewMode]);

  async function sendChatMessage(text: string) {
    if (!text.trim() || sending) return;
    const clean = text.trim();
    setError('');
    const optimisticMsg: SupportMessage = {
      id: -Date.now(),
      ticket_id: ticket?.id || 0,
      sender_type: 'member',
      sender_name: isGuest ? 'Member (অতিথি)' : 'Member (সদস্য)',
      content: clean,
      is_unanswered_by_ai: 0,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);
    setSending(true);
    streamingRef.current = true;
    try {
      const streamEndpoint = isGuest
        ? '/api/support/guest/message/stream'
        : '/api/support/message/stream';
      const fallbackEndpoint = isGuest ? '/api/support/guest/message' : '/api/support/message';
      const payload = isGuest
        ? { content: clean, guestPhone: guestPhoneInput.trim() || resetPhone.trim() || undefined }
        : { content: clean };

      const guestId = getGuestSupportId();
      const customerToken = getCustomerToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'FRUVELLA',
        ...(guestId ? { 'X-Guest-Support-Id': guestId } : {}),
      };
      if (!isGuest && customerToken) {
        headers['Authorization'] = `Bearer ${customerToken}`;
      }

      const res = await fetch(streamEndpoint, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(payload),
      });

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'বার্তা পাঠাতে সমস্যা হয়েছে।');
      }

      if (contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let completed = false;

        const upsertStreamingAi = (textSoFar: string) => {
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === -999999);
            const nextMsg: SupportMessage = {
              id: -999999,
              ticket_id: ticket?.id || 0,
              sender_type: 'ai',
              sender_name: 'FRUVELLA AI সহায়ক',
              content: textSoFar,
              is_unanswered_by_ai: 0,
              created_at: new Date().toISOString(),
            };
            if (idx === -1) return [...prev, nextMsg];
            const copy = [...prev];
            copy[idx] = nextMsg;
            return copy;
          });
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const lines = frame.split('\n');
            let eventName = 'message';
            let dataStr = '';
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            if (!dataStr) continue;
            try {
              const parsed = JSON.parse(dataStr);
              if (eventName === 'delta' && typeof parsed.text === 'string') {
                upsertStreamingAi(parsed.text);
              } else if (eventName === 'done') {
                completed = true;
                if (typeof parsed.guestSessionId === 'string') {
                  setGuestSupportId(parsed.guestSessionId);
                }
                if (parsed.ticket) setTicket(parsed.ticket);
                if (Array.isArray(parsed.messages)) setMessages(parsed.messages);
              } else if (eventName === 'error') {
                throw new Error(parsed.error || 'AI উত্তর দিতে পারেনি।');
              }
            } catch (parseErr: any) {
              if (eventName === 'error') throw parseErr;
            }
          }
        }
        if (!completed) {
          streamingRef.current = false;
          await loadTicket();
        }
      } else {
        const data = await apiFetch<{
          ticket: SupportTicket;
          messages: SupportMessage[];
        }>(
          fallbackEndpoint,
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
          isGuest ? null : undefined
        );
        setTicket(data.ticket);
        setMessages(data.messages);
      }
    } catch (err: any) {
      setMessages((prev) => prev.filter((m) => m.id !== -999999));
      setError(err.message);
    } finally {
      streamingRef.current = false;
      setSending(false);
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim() || sending) return;
    const text = input.trim();
    setInput('');
    await sendChatMessage(text);
  }

  async function handleRequestAgent(customNote?: string) {
    setError('');
    setSending(true);
    try {
      const endpoint = isGuest ? '/api/support/guest/request-agent' : '/api/support/request-agent';
      const payload = isGuest
        ? {
            guestPhone: (guestPhoneInput || resetPhone).trim() || undefined,
            problemSummary: customNote,
          }
        : { problemSummary: customNote };
      const data = await apiFetch<{ ticket: SupportTicket; messages: SupportMessage[] }>(
        endpoint,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
        isGuest ? null : undefined
      );
      setTicket(data.ticket);
      setMessages(data.messages);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  async function handleConfirmResolution() {
    setError('');
    setSending(true);
    try {
      const endpoint = isGuest
        ? '/api/support/guest/confirm-resolution'
        : '/api/support/confirm-resolution';
      const data = await apiFetch<{ ticket: SupportTicket; messages: SupportMessage[] }>(
        endpoint,
        { method: 'POST' },
        isGuest ? null : undefined
      );
      setTicket(data.ticket);
      setMessages(data.messages);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  // Step 2: Verify registered phone exists
  async function handleCheckPhone(e: React.FormEvent) {
    e.preventDefault();
    setResetError('');
    setResetBusy(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        phone: string;
        memberCode: string;
        memberHint: string;
        hasActiveOtp: boolean;
        message: string;
      }>(
        '/api/auth/forgot-password/check-phone',
        {
          method: 'POST',
          body: JSON.stringify({ phone: resetPhone }),
        },
        null
      );
      setResetPhone(res.phone);
      setGuestPhoneInput(res.phone);
      setMemberCheckInfo(res);
      setResetStep(res.hasActiveOtp ? 5 : 3);
    } catch (err: any) {
      setResetError(err.message);
    } finally {
      setResetBusy(false);
    }
  }

  // Step 3: Notify Agent/Admin in unified thread to obtain Admin-generated OTP
  async function handleRequestResetFromAgent() {
    setResetError('');
    setResetBusy(true);
    try {
      await handleRequestAgent(
        `পাসওয়ার্ড রিসেট OTP (${resetPhone})`
      );
      setOtpRequestedToAgent(true);
      setViewMode('password');
      setResetStep(4);
    } catch (err: any) {
      setResetError(err.message);
    } finally {
      setResetBusy(false);
    }
  }

  // Step 5: Verify Admin-provided OTP
  async function handleVerifyAdminOtp(e: React.FormEvent) {
    e.preventDefault();
    setResetError('');
    setResetBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; resetToken: string; message: string }>(
        '/api/auth/forgot-password/verify-otp',
        {
          method: 'POST',
          body: JSON.stringify({ phone: resetPhone, otpCode: adminOtpInput }),
        },
        null
      );
      setResetToken(res.resetToken);
      setResetStep(6);
    } catch (err: any) {
      setResetError(err.message);
    } finally {
      setResetBusy(false);
    }
  }

  // Step 6-7: Set new password directly
  async function handleCompleteReset(e: React.FormEvent) {
    e.preventDefault();
    setResetError('');
    if (newPassword.length < 6) {
      setResetError('নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
      return;
    }
    if (newPassword !== confirmPassword) {
      setResetError('নতুন পাসওয়ার্ড ও নিশ্চিত পাসওয়ার্ড মিলছে না।');
      return;
    }
    setResetBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(
        '/api/auth/forgot-password/complete',
        {
          method: 'POST',
          body: JSON.stringify({
            phone: resetPhone,
            resetToken,
            newPassword,
            confirmPassword,
          }),
        },
        null
      );
      setResetDoneMsg(res.message);
      setResetStep(8);
    } catch (err: any) {
      setResetError(err.message);
    } finally {
      setResetBusy(false);
    }
  }

  const isAgentAccepted = ticket?.ai_paused === 1;
  const isAgentRequested = ticket?.status === 'agent_requested' && ticket?.ai_paused === 0;
  const isResolutionProposed = ticket?.status === 'resolution_proposed';
  const statusTextBn = TICKET_STATUS_LABEL[ticket?.status || 'ai_active'] || 'সক্রিয়';
  const quickTopics = quickTopicsProp && quickTopicsProp.length > 0 ? quickTopicsProp : liveQuickTopics;

  return (
    <div className="bg-white rounded-3xl border border-emerald-100 shadow-sm overflow-hidden flex flex-col min-h-[540px] max-h-[820px]">
      {/* Clean Header — No manual mode-switching tabs */}
      <div
        className={`px-4 py-3.5 text-white flex items-center justify-between gap-2 ${
          hidePasswordResetTab ? 'bg-[#C8102E]' : 'bg-emerald-800'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {onBackToLogin && (
            <button
              type="button"
              onClick={() => onBackToLogin(resetPhone || guestPhoneInput)}
              className="p-2 rounded-xl bg-white/15 hover:bg-white/25 text-white shrink-0"
              title="ফিরে যান"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="w-9 h-9 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
            {viewMode === 'password' ? (
              <KeyRound className="w-4 h-4 text-amber-300" />
            ) : isAgentAccepted ? (
              <Headphones className="w-4 h-4 text-amber-300" />
            ) : (
              <Bot className="w-4 h-4 text-amber-300" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="font-bold text-sm truncate">FRUVELLA গ্রাহক সেবা</h2>
            <p className="text-[11px] text-white/90 truncate">
              {viewMode === 'password'
                ? 'নিরাপদ পাসওয়ার্ড রিসেট সহায়তা'
                : isAgentAccepted
                ? `লাইভ এজেন্ট যুক্ত (${ticket?.assigned_agent_name || 'Agent Support'}) · ${statusTextBn}`
                : isAgentRequested
                ? `এজেন্টের অনুরোধ অপেক্ষমাণ${ticket?.queue_position ? ` · সিরিয়াল #${ticket.queue_position}` : ''}`
                : 'তাৎক্ষণিক সহায়তা কেন্দ্র'}
            </p>
          </div>
        </div>

        {ticket?.ticket_number && (
          <span className="text-[10px] font-mono-num text-white/80 shrink-0">
            {ticket.ticket_number}
          </span>
        )}
      </div>

      {/* ================================================================ */}
      {/* UNIFIED CONVERSATION THREAD (AI & AGENT CHAT WITH INLINE ACTIONS) */}
      {/* ================================================================ */}
      {viewMode === 'chat' && (
        <>
          {isGuest && (
            <div className="px-3.5 py-2.5 bg-emerald-50/70 border-b border-emerald-100 flex flex-col gap-1.5 text-xs">
              <span className="text-emerald-900 font-medium text-[11px]">
                যাচাই ও দ্রুত সহায়তার জন্য আপনার মোবাইল নম্বর দিন:
              </span>
              <input
                type="tel"
                value={guestPhoneInput}
                onChange={(e) => setGuestPhoneInput(e.target.value)}
                placeholder="আপনার মোবাইল নম্বর (যেমন: 01XXXXXXXXX)"
                className="px-3 py-1.5 rounded-xl border border-emerald-200 bg-white font-mono-num text-xs w-full focus:outline-none focus:border-emerald-600"
              />
            </div>
          )}

          {(isAgentAccepted || isAgentRequested) && (
            <div className="px-4 py-2 bg-orange-50/90 border-b border-orange-200 flex items-center gap-2 text-xs text-orange-950 font-medium">
              <Headphones className="w-4 h-4 text-orange-600 shrink-0" />
              <span>
                {isAgentAccepted
                  ? `লাইভ এজেন্ট (${ticket?.assigned_agent_name || 'Agent Support'}) এই চ্যাটে যুক্ত আছেন`
                  : `এজেন্টের জন্য অনুরোধ অপেক্ষমাণ${
                      ticket?.queue_position ? ` (সিরিয়াল #${ticket.queue_position})` : ''
                    } — অপেক্ষার সময় নিচে AI সহায়ক সক্রিয় আছে`}
              </span>
            </div>
          )}

          {isResolutionProposed && (
            <div className="px-5 py-3 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs sm:text-sm font-medium text-amber-950">
                এজেন্ট সমস্যার সমাধান প্রস্তাব করেছেন। সমাধান হলে নিশ্চিত করুন:
              </p>
              <button
                type="button"
                onClick={handleConfirmResolution}
                disabled={sending}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold min-h-[40px]"
              >
                <CheckCircle2 className="w-4 h-4" />
                সমস্যা সমাধান হয়েছে (নিশ্চিত করুন)
              </button>
            </div>
          )}

          {/* Quick Help Chips (Payment, Dividend Rules & Admin-Managed Topics) */}
          {quickTopics.length > 0 && (
            <div className="px-4 py-2 bg-white border-b border-slate-100 flex items-center gap-2 overflow-x-auto text-xs">
              {quickTopics.map((topic, idx) => (
                <button
                  key={`${topic}-${idx}`}
                  type="button"
                  onClick={() => sendChatMessage(topic)}
                  disabled={sending}
                  className="px-3 py-1 rounded-full bg-slate-50 border border-slate-200 text-slate-700 font-semibold whitespace-nowrap hover:bg-emerald-50 hover:border-emerald-200"
                >
                  {topic}
                </button>
              ))}
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-[#F7FAF7]">
            {messages.map((m) => {
              if (m.sender_type === 'system') {
                return (
                  <div key={m.id} className="text-center">
                    <span className="inline-block px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-700">
                      {m.content}
                    </span>
                  </div>
                );
              }
              const isMember = m.sender_type === 'member';
              const isAgent = m.sender_type === 'agent';
              const badgeText = isMember ? 'Member' : isAgent ? 'Agent Support' : 'AI Support';
              const actionType =
                m.action_type ||
                (!isMember && !isAgent
                  ? m.content.includes('পাসওয়ার্ড রিসেট')
                    ? 'forgot_password'
                    : m.content.includes('এজেন্টের সাথে কথা বলুন') ||
                      m.content.includes('এজেন্টের সঙ্গে কথা বলুন')
                    ? 'escalate_agent'
                    : null
                  : null);

              return (
                <div key={m.id} className={`flex flex-col ${isMember ? 'items-end' : 'items-start'}`}>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mb-1 px-1">
                    {!isMember &&
                      (isAgent ? (
                        <Headphones className="w-3.5 h-3.5 text-orange-600" />
                      ) : (
                        <Bot className="w-3.5 h-3.5 text-emerald-700" />
                      ))}
                    <span
                      className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                        isAgent
                          ? 'bg-orange-100 text-orange-800'
                          : isMember
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-100 text-emerald-900'
                      }`}
                    >
                      {badgeText}
                    </span>
                    <span className="font-semibold text-slate-600">{m.sender_name}</span>
                    <span>·</span>
                    <span>{formatDateTimeBn(m.created_at)}</span>
                  </div>
                  <div
                    className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                      isMember
                        ? 'bg-emerald-700 text-white rounded-br-sm'
                        : isAgent
                        ? 'bg-orange-50 border border-orange-200 text-slate-900 rounded-bl-sm'
                        : 'bg-white border border-emerald-100 text-slate-900 rounded-bl-sm'
                    }`}
                  >
                    <p>{m.content}</p>

                    {!isMember && actionType && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap gap-2">
                        {actionType === 'forgot_password' && !hidePasswordResetTab && (
                          <button
                            type="button"
                            onClick={() => setViewMode('password')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 text-xs font-bold shadow-xs"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            পাসওয়ার্ড রিসেট শুরু করুন
                          </button>
                        )}

                        {!isAgentAccepted &&
                          !isAgentRequested &&
                          liveSupportEnabled &&
                          (actionType === 'escalate_agent' || actionType === 'forgot_password') && (
                            <button
                              type="button"
                              onClick={() =>
                                handleRequestAgent(
                                  actionType === 'forgot_password'
                                    ? 'পাসওয়ার্ড রিসেট OTP সহায়তা'
                                    : undefined
                                )
                              }
                              disabled={sending}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white text-xs font-bold shadow-xs"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              এজেন্টের সাথে কথা বলুন
                            </button>
                          )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {sending && !messages.some((m) => m.id === -999999) && (
              <div className="flex items-center gap-2 text-xs text-emerald-800 px-2">
                <Clock className="w-3.5 h-3.5 animate-spin" />
                <span>তাৎক্ষণিক উত্তর আসছে...</span>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {error && (
            <div className="px-4 py-2 bg-red-50 border-t border-red-200 text-xs text-red-700">{error}</div>
          )}

          <div className="p-3 sm:p-4 bg-white border-t border-slate-100">
            <form onSubmit={handleSend} className="flex items-center gap-2.5">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  isAgentAccepted
                    ? 'এজেন্টকে আপনার বার্তা লিখুন (বাংলা বা বাংলিশ)...'
                    : 'সহজ বাংলা বা বাংলিশে প্রশ্ন লিখুন...'
                }
                className="flex-1 px-4 py-3 rounded-2xl bg-slate-50 border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="px-5 py-3 rounded-2xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm inline-flex items-center gap-1.5 min-h-[46px] shrink-0"
              >
                <Send className="w-4 h-4" />
                পাঠান
              </button>
            </form>
          </div>
        </>
      )}

      {/* ================================================================ */}
      {/* 8-STEP ADMIN-OTP PASSWORD RESET (OPENED VIA MESSAGE OR LOGIN LINK) */}
      {/* ================================================================ */}
      {viewMode === 'password' && !hidePasswordResetTab && (
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 bg-[#F7FAF7] space-y-5">
          <div className="bg-white rounded-2xl border border-emerald-100 p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-emerald-800">
                ধাপ {resetStep} / ৮ · অ্যাডমিন OTP ভিত্তিক নিরাপদ পাসওয়ার্ড রিসেট
              </p>
              <p className="text-xs text-slate-600 mt-0.5">
                FRUVELLA-তে কোনো SMS OTP নেই। পাসওয়ার্ড রিসেটের এককালীন OTP শুধু অনুমোদিত অ্যাডমিন প্রদান করেন।
              </p>
            </div>
            <button
              type="button"
              onClick={() => setViewMode('chat')}
              className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold hover:bg-emerald-100"
            >
              ← চ্যাটে ফিরে যান
            </button>
          </div>

          {resetError && (
            <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800 font-medium">
              {resetError}
            </div>
          )}

          {/* Step 2: Check Registered Phone */}
          {resetStep === 2 && (
            <form
              onSubmit={handleCheckPhone}
              className="bg-white rounded-3xl border border-emerald-100 p-6 space-y-4 shadow-sm max-w-xl mx-auto"
            >
              <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-emerald-50 border border-emerald-100">
                <Bot className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <p className="text-xs sm:text-sm text-emerald-950 leading-relaxed">
                  ধাপ ২: আপনার FRUVELLA অ্যাকাউন্টে নিবন্ধিত ১১ সংখ্যার মোবাইল নম্বর লিখুন। আমরা নম্বরটি যাচাই করব।
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">নিবন্ধিত মোবাইল নম্বর</label>
                <input
                  type="tel"
                  required
                  value={resetPhone}
                  onChange={(e) => setResetPhone(e.target.value)}
                  placeholder="01XXXXXXXXX"
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-mono-num focus:outline-none focus:border-emerald-600"
                />
              </div>
              <button
                type="submit"
                disabled={resetBusy || resetPhone.trim().length < 10}
                className="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm"
              >
                {resetBusy ? 'নম্বর যাচাই হচ্ছে...' : 'মোবাইল নম্বর যাচাই করুন'}
              </button>
            </form>
          )}

          {/* Step 3 & 4: Request Admin OTP via Agent / Wait or Enter if already issued */}
          {(resetStep === 3 || resetStep === 4) && (
            <div className="bg-white rounded-3xl border border-emerald-100 p-6 space-y-4 shadow-sm max-w-xl mx-auto">
              <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-100 text-xs sm:text-sm text-emerald-950 space-y-1">
                <p className="font-bold">
                  যাচাইকৃত নম্বর: <span className="font-mono-num">{resetPhone}</span> ({memberCheckInfo?.memberHint} ·{' '}
                  {memberCheckInfo?.memberCode})
                </p>
                <p>
                  {resetStep === 3
                    ? 'ধাপ ৩: আপনার এই নম্বরের জন্য সক্রিয় কোনো অ্যাডমিন OTP নেই। নিচের বাটনে ক্লিক করে এজেন্টের মাধ্যমে অনুমোদিত অ্যাডমিনের কাছে OTP অনুরোধ পাঠান।'
                    : 'ধাপ ৪: আপনার অনুরোধ এজেন্ট চ্যাটে পাঠানো হয়েছে। অ্যাডমিন আপনার জন্য এককালীন OTP তৈরি করলে সেটি এজেন্ট চ্যাট থেকে সংগ্রহ করে নিচে পরবর্তী ধাপে দিন।'}
                </p>
              </div>

              {!otpRequestedToAgent && (
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={handleRequestResetFromAgent}
                  className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold text-sm inline-flex items-center justify-center gap-2"
                >
                  <Headphones className="w-4 h-4" />
                  এজেন্টের মাধ্যমে অ্যাডমিন OTP অনুরোধ পাঠান
                </button>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setResetStep(5)}
                  className="flex-1 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm"
                >
                  আমার কাছে অ্যাডমিন OTP আছে → ধাপ ৫-এ যান
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('chat')}
                  className="px-4 py-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-emerald-950 font-bold text-xs"
                >
                  এজেন্ট চ্যাট দেখুন
                </button>
              </div>
              <button
                type="button"
                onClick={() => setResetStep(2)}
                className="text-xs font-bold text-slate-500 hover:text-slate-700"
              >
                ← নম্বর পরিবর্তন করুন
              </button>
            </div>
          )}

          {/* Step 5: Verify Admin-Generated OTP */}
          {resetStep === 5 && (
            <form
              onSubmit={handleVerifyAdminOtp}
              className="bg-white rounded-3xl border border-emerald-100 p-6 space-y-4 shadow-sm max-w-xl mx-auto"
            >
              <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-amber-50 border border-amber-200">
                <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <p className="text-xs sm:text-sm text-emerald-950 leading-relaxed">
                  ধাপ ৫: অনুমোদিত অ্যাডমিন প্রদত্ত এককালীন ৬ সংখ্যার OTP কোডটি নিচে লিখুন (<span className="font-mono-num font-bold">{resetPhone}</span>)।
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">অ্যাডমিন প্রদত্ত OTP কোড</label>
                <input
                  type="text"
                  required
                  value={adminOtpInput}
                  onChange={(e) => setAdminOtpInput(e.target.value)}
                  placeholder="৬ সংখ্যার OTP কোড লিখুন"
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-mono-num focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setResetStep(3)}
                  className="px-4 py-3 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm"
                >
                  পিছনে
                </button>
                <button
                  type="submit"
                  disabled={resetBusy || adminOtpInput.trim().length < 4}
                  className="flex-1 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm"
                >
                  {resetBusy ? 'OTP যাচাই হচ্ছে...' : 'OTP যাচাই করুন (ধাপ ৫)'}
                </button>
              </div>
            </form>
          )}

          {/* Step 6 & 7: Enter New Password & Save */}
          {resetStep === 6 && (
            <form
              onSubmit={handleCompleteReset}
              className="bg-white rounded-3xl border border-emerald-100 p-6 space-y-4 shadow-sm max-w-xl mx-auto"
            >
              <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200">
                <Lock className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <p className="text-xs sm:text-sm text-emerald-950 leading-relaxed">
                  ধাপ ৬–৭: আপনার OTP যাচাই সফল হয়েছে! এখন আপনার নিজের পছন্দের নতুন পাসওয়ার্ড লিখুন ও সংরক্ষণ করুন।
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="নতুন পাসওয়ার্ড লিখুন"
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">নতুন পাসওয়ার্ড নিশ্চিত করুন</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="আবার নতুন পাসওয়ার্ড লিখুন"
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
                />
              </div>
              <button
                type="submit"
                disabled={resetBusy}
                className="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm"
              >
                {resetBusy ? 'সংরক্ষণ হচ্ছে...' : 'নতুন পাসওয়ার্ড সংরক্ষণ করুন (ধাপ ৭)'}
              </button>
            </form>
          )}

          {/* Step 8: Success */}
          {resetStep === 8 && (
            <div className="bg-white rounded-3xl border border-emerald-200 p-6 space-y-4 shadow-sm max-w-xl mx-auto text-center">
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-7 h-7 text-emerald-700" />
              </div>
              <h3 className="font-bold text-base text-slate-900">পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে!</h3>
              <p className="text-sm text-slate-700">{resetDoneMsg}</p>
              {onBackToLogin && (
                <button
                  type="button"
                  onClick={() => onBackToLogin(resetPhone)}
                  className="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm"
                >
                  ধাপ ৮: নতুন পাসওয়ার্ড দিয়ে লগইন করুন
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
