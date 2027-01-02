import React, { useCallback, useEffect, useState } from 'react';
import {
  Headphones,
  ArrowLeft,
  Send,
  CheckCircle2,
  UserCheck,
  LogOut,
  MessageSquare,
  Paperclip,
  X,
} from 'lucide-react';
import { apiFetch, formatDateTimeBn, getAgentToken, resolveApiUrl, setAgentToken } from '../api.ts';
import { SupportTicket, UserProfile } from '../types.ts';
import { FruvellaLogo, setBrandLogoUrl } from './FruitVisual.tsx';
import { ChatMediaItem } from '../lib/firebaseMedia';

interface AgentPortalProps {
  onBackToCustomer: () => void;
}

type AgentSection = 'pending' | 'accepted' | 'active' | 'completed';

const AGENT_STATUS_LABELS: Record<string, string> = {
  new_request: 'নতুন অনুরোধ',
  agent_requested: 'অপেক্ষমাণ',
  agent_active: 'এজেন্ট উত্তর দিয়েছেন',
  waiting_member: 'সদস্যের উত্তর প্রয়োজন',
  resolution_proposed: 'সমাধান প্রস্তাবিত',
  resolved: 'সমাধান হয়েছে',
  ai_active: 'AI সক্রিয়',
};

export function AgentPortal({ onBackToCustomer }: AgentPortalProps) {
  const [agent, setAgent] = useState<UserProfile | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [section, setSection] = useState<AgentSection>('pending');
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [replyText, setReplyText] = useState('');
  const [replyMedia, setReplyMedia] = useState<{
    mediaUrl: string;
    mediaType: 'image' | 'video';
    mediaName: string;
  } | null>(null);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [agentReferralShareEnabled, setAgentReferralShareEnabled] = useState(true);
  const [agentReferralCodes, setAgentReferralCodes] = useState<
    Array<{ id: number; code: string; label: string; used_count: number; max_uses: number | null; expires_at: string | null }>
  >([]);
  const agentTypingTimerRef = React.useRef<number | null>(null);
  const agentTypingLastSentRef = React.useRef<number>(0);

  function sendAgentTyping(ticketId: number | null, typing: boolean) {
    if (!ticketId) return;
    const targetTicket = tickets.find((t) => t.id === ticketId);
    apiFetch(
      `/api/support-desk/tickets/${ticketId}/typing`,
      {
        method: 'POST',
        body: JSON.stringify({
          typing,
          ...(targetTicket?.ticket_number ? { ticketDocId: targetTicket.ticket_number } : {}),
        }),
      },
      getAgentToken() || undefined
    ).catch(() => {});
  }

  useEffect(() => {
    apiFetch<{ settings?: Record<string, string> }>('/api/config/live', {}, null)
      .then((cfg) => {
        if (cfg.settings) setBrandLogoUrl(cfg.settings.custom_logo_url || '');
      })
      .catch(() => {});

    (async () => {
      try {
        const existingToken = getAgentToken();
        if (!existingToken) {
          const probeRes = await fetch(resolveApiUrl('/api/agent/session-status'), {
            credentials: 'include',
          }).catch(() => null);
          const ct = (probeRes?.headers.get('content-type') || '').toLowerCase();
          if (!probeRes || !probeRes.ok || !ct.includes('application/json')) return;
          const probe = (await probeRes.json().catch(() => null)) as { authenticated?: boolean } | null;
          if (!probe?.authenticated) return;
        }
        const res = await apiFetch<{ user?: UserProfile }>(
          '/api/agent/session',
          {},
          existingToken || undefined
        );
        if (res.user && (res.user.role === 'agent' || res.user.role === 'admin')) {
          setAgent(res.user);
        }
      } catch {
        // ignore unauthenticated probe error
      } finally {
        setCheckingSession(false);
      }
    })();
  }, []);

  const loadTickets = useCallback(async () => {
    try {
      const res = await apiFetch<{
        tickets: SupportTicket[];
        agentReferralShareEnabled?: boolean;
        agentReferralCodes?: Array<{
          id: number;
          code: string;
          label: string;
          used_count: number;
          max_uses: number | null;
          expires_at: string | null;
        }>;
      }>(
        '/api/support-desk/tickets',
        {},
        getAgentToken() || undefined
      );
      setTickets(res.tickets);
      setAgentReferralShareEnabled(res.agentReferralShareEnabled !== false);
      setAgentReferralCodes(res.agentReferralCodes || []);
      setSelectedId((prev) => prev ?? (res.tickets[0]?.id || null));
    } catch {
      // ignore transient poll error
    }
  }, []);

  const markTicketRead = useCallback(async (ticketId: number) => {
    try {
      await apiFetch(
        `/api/support-desk/tickets/${ticketId}/read`,
        { method: 'POST' },
        getAgentToken() || undefined
      );
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    if (!agent) return;
    loadTickets();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loadTickets();
    }, 15000);
    const onFocus = () => loadTickets();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [agent, loadTickets]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>(
        '/api/agent/login',
        {
          method: 'POST',
          body: JSON.stringify({ phone, password }),
        },
        null
      );
      setAgentToken(res.token);
      setAgent(res.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAccept(ticketId: number) {
    setError('');
    setBusy(true);
    try {
      await apiFetch(
        `/api/support-desk/tickets/${ticketId}/accept`,
        { method: 'POST' },
        getAgentToken() || undefined
      );
      setSection('active');
      await loadTickets();
    } catch (err: any) {
      setError(err.message);
      await loadTickets();
    } finally {
      setBusy(false);
    }
  }

  async function handleSelectReplyMedia(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    const isImage = /^image\/(jpeg|jpg|png|webp|gif)$/i.test(file.type);
    const isVideo = /^video\/(mp4|webm|quicktime)$/i.test(file.type);
    if (!isImage && !isVideo) {
      setError('সমর্থিত ফরম্যাট: JPG, PNG, WEBP, GIF ছবি অথবা MP4, WEBM, MOV ভিডিও।');
      return;
    }
    const maxBytes = isImage ? 5 * 1024 * 1024 : 20 * 1024 * 1024;
    if (file.size > maxBytes) {
      setError(
        isImage
          ? 'ছবির আকার সর্বোচ্চ ৫ মেগাবাইট হতে পারবে।'
          : 'ভিডিওর আকার সর্বোচ্চ ২০ মেগাবাইট হতে পারবে।'
      );
      return;
    }
    setUploadingMedia(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          typeof reader.result === 'string'
            ? resolve(reader.result)
            : reject(new Error('ফাইল পড়া যায়নি।'));
        reader.onerror = () => reject(new Error('ফাইল পড়া যায়নি।'));
        reader.readAsDataURL(file);
      });
      const res = await apiFetch<{
        mediaUrl: string;
        mediaType: 'image' | 'video';
        mediaName: string;
      }>(
        '/api/support/media',
        {
          method: 'POST',
          body: JSON.stringify({ dataUrl, fileName: file.name, mimeType: file.type }),
        },
        getAgentToken() || undefined
      );
      setReplyMedia({
        mediaUrl: res.mediaUrl,
        mediaType: res.mediaType,
        mediaName: res.mediaName,
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUploadingMedia(false);
    }
  }

  async function handleReply(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId || (!replyText.trim() && !replyMedia)) return;
    setError('');
    setBusy(true);
    try {
      const targetTicket = tickets.find((t) => t.id === selectedId);
      await apiFetch(
        `/api/support-desk/tickets/${selectedId}/reply`,
        {
          method: 'POST',
          body: JSON.stringify({
            content: replyText.trim(),
            ...(replyMedia ? replyMedia : {}),
            ...(targetTicket?.ticket_number ? { ticketDocId: targetTicket.ticket_number } : {}),
          }),
        },
        getAgentToken() || undefined
      );
      if (agentTypingTimerRef.current) {
        window.clearTimeout(agentTypingTimerRef.current);
        agentTypingTimerRef.current = null;
      }
      agentTypingLastSentRef.current = 0;
      setReplyText('');
      setReplyMedia(null);
      await loadTickets();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteResolution(ticketId: number) {
    setError('');
    setBusy(true);
    try {
      await apiFetch(
        `/api/support-desk/tickets/${ticketId}/propose-resolution`,
        { method: 'POST' },
        getAgentToken() || undefined
      );
      await loadTickets();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-[#F7FAF7] flex items-center justify-center p-4">
        <div className="w-8 h-8 border-4 border-orange-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!agent) {
    return (
      <div className="min-h-screen bg-[#F7FAF7] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-3xl border border-emerald-100 shadow-sm p-6 sm:p-8 space-y-5">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={onBackToCustomer}
              className="inline-flex items-center gap-1 text-sm font-semibold text-slate-600 hover:text-emerald-800"
            >
              <ArrowLeft className="w-4 h-4" />
              গ্রাহক অ্যাপ
            </button>
            <span className="text-xs font-bold text-orange-600">লাইভ এজেন্ট পোর্টাল</span>
          </div>

          <div className="text-center space-y-2">
            <div className="inline-flex justify-center">
              <FruvellaLogo size="md" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">FRUVELLA এজেন্ট প্রবেশ</h1>
            <p className="text-xs text-slate-500">
              অ্যাডমিন কর্তৃক প্রদত্ত এজেন্ট মোবাইল নম্বর ও পাসওয়ার্ড দিয়ে লগইন করুন।
            </p>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="এজেন্ট মোবাইল নম্বর (01XXXXXXXXX)"
              className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm"
            />
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="পাসওয়ার্ড"
              className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-sm min-h-[44px]"
            >
              {busy ? 'প্রবেশ করা হচ্ছে...' : 'এজেন্ট প্যানেলে প্রবেশ করুন'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const pendingList = tickets.filter((t) => t.status === 'agent_requested' && !t.assigned_agent_id);
  const acceptedList = tickets.filter((t) => t.assigned_agent_id === agent.id && t.status !== 'resolved');
  const activeList = tickets.filter((t) => t.ai_paused === 1 && t.status !== 'resolved');
  const completedList = tickets.filter((t) => t.status === 'resolved');

  const visibleList =
    section === 'pending'
      ? pendingList
      : section === 'accepted'
      ? acceptedList
      : section === 'active'
      ? activeList
      : completedList;

  const selectedTicket = tickets.find((t) => t.id === selectedId) || visibleList[0] || null;

  return (
    <div className="min-h-screen bg-[#F7FAF7] flex flex-col">
      <header className="bg-white border-b border-emerald-100 px-4 sm:px-6 h-16 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <FruvellaLogo size="sm" />
          <span className="text-xs sm:text-sm font-bold text-orange-600">
            লাইভ সাপোর্ট এজেন্ট · {agent.name} ({agent.member_code})
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            apiFetch('/api/agent/logout', { method: 'POST' }, null).catch(() => {});
            setAgentToken(null);
            setAgent(null);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-red-50 text-xs font-bold text-slate-700"
        >
          <LogOut className="w-4 h-4" />
          লগআউট
        </button>
      </header>

      {error && (
        <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 pt-3">
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700">
            {error}
          </div>
        </div>
      )}

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* 4-Section Ticket Queue */}
        <section className="lg:col-span-4 bg-white rounded-3xl border border-emerald-100 p-4 space-y-3">
          <h2 className="font-bold text-slate-900 flex items-center gap-2 text-sm">
            <Headphones className="w-4 h-4 text-orange-600" />
            এজেন্ট রিকোয়েস্ট ড্যাশবোর্ড
          </h2>

          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => setSection('pending')}
              className={`px-2.5 py-2 rounded-xl font-bold text-left ${
                section === 'pending' ? 'bg-orange-500 text-white' : 'bg-slate-100 text-slate-700'
              }`}
            >
              Pending Requests ({pendingList.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('accepted')}
              className={`px-2.5 py-2 rounded-xl font-bold text-left ${
                section === 'accepted' ? 'bg-emerald-700 text-white' : 'bg-slate-100 text-slate-700'
              }`}
            >
              Accepted ({acceptedList.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('active')}
              className={`px-2.5 py-2 rounded-xl font-bold text-left ${
                section === 'active' ? 'bg-emerald-700 text-white' : 'bg-slate-100 text-slate-700'
              }`}
            >
              Active Chat ({activeList.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('completed')}
              className={`px-2.5 py-2 rounded-xl font-bold text-left ${
                section === 'completed' ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-700'
              }`}
            >
              Completed ({completedList.length})
            </button>
          </div>

          {visibleList.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">এই বিভাগে কোনো রিকোয়েস্ট নেই।</p>
          ) : (
            <div className="space-y-2 max-h-[480px] overflow-y-auto">
              {visibleList.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(t.id);
                    if ((t.unread_for_agent || 0) > 0) {
                      markTicketRead(t.id).then(loadTickets);
                    }
                  }}
                  className={`w-full text-left p-3.5 rounded-2xl border transition-colors ${
                    selectedTicket?.id === t.id
                      ? 'bg-emerald-50 border-emerald-600'
                      : 'bg-white border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex justify-between items-center text-xs gap-1">
                    <span className="font-bold text-slate-900 truncate inline-flex items-center gap-1.5">
                      <span className="truncate">{t.member_name}</span>
                      {(t.is_guest || t.member_code === 'GUEST') && (
                        <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-bold shrink-0">
                          অতিথি
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {(t.unread_for_agent || 0) > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold">
                          {t.unread_for_agent} অপঠিত
                        </span>
                      )}
                      <span className="font-mono-num text-emerald-800 font-bold">{t.member_code}</span>
                    </div>
                  </div>
                  {t.problem_summary && (
                    <p className="text-[11px] text-slate-600 line-clamp-2 mt-1">
                      সমস্যা: {t.problem_summary}
                    </p>
                  )}
                  <div className="flex justify-between items-center mt-1.5 text-[11px]">
                    <span className="font-semibold text-orange-600 inline-flex items-center gap-1.5">
                      {t.queue_position ? (
                        <span className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-800 font-mono-num text-[10px] font-bold">
                          সিরিয়াল #{t.queue_position}
                        </span>
                      ) : null}
                      {AGENT_STATUS_LABELS[t.status] || t.status}
                      {t.agent_replied === 1 && t.status !== 'resolved' ? ' · উত্তর দেওয়া হয়েছে' : ''}
                    </span>
                    <span className="text-slate-400">{formatDateTimeBn(t.updated_at)}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Active Chat & Details */}
        <section className="lg:col-span-8 bg-white rounded-3xl border border-emerald-100 overflow-hidden flex flex-col min-h-[520px]">
          {!selectedTicket ? (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-500 text-sm p-8">
              <MessageSquare className="w-8 h-8 mb-2 text-emerald-700" />
              বাম পাশ থেকে একটি রিকোয়েস্ট নির্বাচন করুন।
            </div>
          ) : (
            <>
              <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 bg-slate-50">
                <div>
                  <p className="font-bold text-sm text-slate-900 flex items-center gap-2 flex-wrap">
                    <span>{selectedTicket.member_name}</span>
                    <span>· স্থায়ী আইডি:</span>
                    <span className="font-mono-num text-emerald-800">{selectedTicket.member_code}</span>
                    {selectedTicket.queue_position ? (
                      <span className="px-2 py-0.5 rounded-lg bg-orange-100 text-orange-800 font-mono-num text-xs font-bold">
                        অপেক্ষা সিরিয়াল #{selectedTicket.queue_position}
                      </span>
                    ) : null}
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {!(selectedTicket.is_guest || selectedTicket.member_code === 'GUEST') &&
                    selectedTicket.member_phone &&
                    !/অতিথি/i.test(String(selectedTicket.member_phone)) ? (
                      <>
                        মোবাইল: <span className="font-mono-num">{selectedTicket.member_phone}</span> ·{' '}
                      </>
                    ) : null}
                    সমস্যার বিবরণ: {selectedTicket.problem_summary || 'সাধারণ সহায়তা'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {(selectedTicket.status === 'agent_requested' ||
                    (selectedTicket.status === 'ai_active' && selectedTicket.ai_paused === 0)) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleAccept(selectedTicket.id)}
                      className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <UserCheck className="w-4 h-4" />
                      রিকোয়েস্ট গ্রহণ করুন (AI থামান)
                    </button>
                  )}
                  {selectedTicket.status !== 'resolved' &&
                    (selectedTicket.status === 'agent_active' ||
                      selectedTicket.status === 'agent_requested' ||
                      selectedTicket.ai_paused === 1) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleCompleteResolution(selectedTicket.id)}
                      className="px-3.5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      সমাধান হয়ে গেছে
                    </button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-[#F7FAF7] max-h-[430px]">
                {(selectedTicket.ai_transfer_summary ||
                  selectedTicket.agent_handoff_details ||
                  selectedTicket.problem_summary) && (
                  <div className="w-full rounded-xl border border-indigo-200 bg-indigo-50/80 p-3.5 space-y-1">
                    <p className="text-xs font-extrabold text-indigo-900">
                      AI সংগৃহীত সমস্যার সারসংক্ষেপ
                    </p>
                    <p className="text-xs text-slate-800 whitespace-pre-wrap break-words leading-relaxed">
                      {selectedTicket.ai_transfer_summary ||
                        selectedTicket.agent_handoff_details ||
                        selectedTicket.problem_summary}
                    </p>
                  </div>
                )}
                {(selectedTicket.messages || []).map((m) => {
                  const isAgentSender =
                    m.sender_type === 'agent' || (m as any).migrated_sender_type === 'agent';
                  return (
                    <div
                      key={m.id}
                      className="flex flex-col w-full min-w-0"
                    >
                      <span className="text-[11px] text-slate-500 mb-0.5">
                        <span className="font-bold mr-1">
                          [{isAgentSender ? 'Agent Support' : (m.sender_type === 'member' || m.sender_type === 'user') ? 'Member' : 'AI Support'}]
                        </span>
                        {m.sender_name} · {formatDateTimeBn(m.created_at)}
                      </span>
                      <div
                        className={`w-full max-w-full min-w-0 px-4 py-2.5 rounded-2xl text-sm whitespace-pre-wrap break-words space-y-2 ${
                          isAgentSender
                            ? 'bg-orange-500 text-white'
                            : (m.sender_type === 'member' || m.sender_type === 'user')
                            ? 'bg-white border border-slate-200 text-slate-900'
                            : 'bg-emerald-50 border border-emerald-200 text-emerald-950'
                        }`}
                      >
                        <ChatMediaItem
                          mediaUrl={m.media_url || undefined}
                          mediaType={m.media_type as any}
                          mediaName={m.media_name || undefined}
                        />
                        {m.content && <span>{m.content}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>

              {selectedTicket.status !== 'resolved' && (
                <div className="border-t border-slate-100">
                  <div className="px-4 py-2 bg-amber-50/70 border-b border-amber-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                    {agentReferralShareEnabled ? (
                      <>
                        <span className="font-semibold text-amber-950">
                          যাচাইকৃত গ্রাহককে দেওয়ার জন্য সক্রিয় রেফার কোড:
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {agentReferralCodes.length === 0 ? (
                            <span className="text-slate-500">কোনো সক্রিয় অ্যাডমিন কোড নেই</span>
                          ) : (
                            agentReferralCodes.slice(0, 4).map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() =>
                                  setReplyText(
                                    `যাচাই সম্পন্ন হয়েছে। নিবন্ধনের জন্য আপনার রেফার কোড: ${c.code}`
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 hover:bg-amber-100 font-mono-num font-bold text-emerald-900"
                                title={c.label}
                              >
                                + {c.code}
                              </button>
                            ))
                          )}
                        </div>
                      </>
                    ) : (
                      <span className="text-slate-600 font-medium">
                        অ্যাডমিন প্যানেল থেকে এজেন্ট রেফার কোড শেয়ার সাময়িকভাবে বন্ধ রয়েছে।
                      </span>
                    )}
                  </div>
                  {replyMedia && (
                    <div className="px-4 py-2 bg-emerald-50 border-b border-emerald-100 flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-semibold text-emerald-900">
                        সংযুক্ত {replyMedia.mediaType === 'video' ? 'ভিডিও' : 'ছবি'}: {replyMedia.mediaName}
                      </span>
                      <button
                        type="button"
                        onClick={() => setReplyMedia(null)}
                        className="text-red-700 hover:text-red-900 p-1"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                  <form onSubmit={handleReply} className="p-4 flex gap-2 items-center">
                    <label className="px-3 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0">
                      <Paperclip className="w-4 h-4" />
                      <span className="hidden sm:inline">{uploadingMedia ? 'আপলোড...' : 'ছবি/ভিডিও'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                        onChange={handleSelectReplyMedia}
                        disabled={uploadingMedia || busy}
                        className="hidden"
                      />
                    </label>
                    <input
                      type="text"
                      value={replyText}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReplyText(val);
                        if (agentTypingTimerRef.current) {
                          window.clearTimeout(agentTypingTimerRef.current);
                          agentTypingTimerRef.current = null;
                        }
                        if (val.trim() && selectedId) {
                          const nowMs = Date.now();
                          if (nowMs - agentTypingLastSentRef.current >= 3500) {
                            agentTypingLastSentRef.current = nowMs;
                            sendAgentTyping(selectedId, true);
                          }
                          agentTypingTimerRef.current = window.setTimeout(() => {
                            agentTypingLastSentRef.current = 0;
                            agentTypingTimerRef.current = null;
                            sendAgentTyping(selectedId, false);
                          }, 3500);
                        } else if (agentTypingLastSentRef.current > 0 && selectedId) {
                          agentTypingLastSentRef.current = 0;
                          sendAgentTyping(selectedId, false);
                        }
                      }}
                      placeholder="সদস্যকে সরাসরি উত্তর লিখুন..."
                      className="flex-1 px-4 py-2.5 rounded-xl border border-slate-200 text-sm"
                    />
                    <button
                      type="submit"
                      disabled={busy || uploadingMedia || (!replyText.trim() && !replyMedia)}
                      className="px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm inline-flex items-center gap-1.5"
                    >
                      <Send className="w-4 h-4" />
                      পাঠান
                    </button>
                  </form>
                </div>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}
