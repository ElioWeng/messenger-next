'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api, timeLabel, avatarColor, initials } from '@/lib/client';
import type { Me } from '@/lib/client';
import EmojiPanel from './EmojiPanel';
import CallOverlay, { type CallInfo } from './CallOverlay';
import ChannelSubscribeButton from './ChannelSubscribeButton';
import ChannelPostViews from './ChannelPostViews';
import GroupPanel from './GroupPanel';

/* 聊天窗口（U-06–U-12，Phase 1B）：
   - 头栏固定（在滚动容器之外，移动端不再被自动滚动顶出画面；自动滚动改用
     容器 scrollTop，不再用 scrollIntoView，避免整页滚动带走 header）。
   - 气泡 14px 圆角、自己消息尾部收敛、时间戳+回执在气泡内右下角、长消息折叠。
   - 日期 pill、未读分隔线（按打开前真实未读数定位）、Telegram 式引用、
     转发头、撤回居中灰 pill、编辑标记气泡内小字。
   - 圆角输入框（自动增高，修复 placeholder 换行裁剪）、附件+贴纸/Emoji、
     空输入话筒 / 有文字发送箭头切换、正在输入提示。 */

export interface ChatMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  type: string;
  body: string | null;
  reply_to: { id: string; sender_id: string; type: string; body: string | null; is_recalled: boolean } | null;
  forwarded_from_message_id: string | null;
  forwarded_from_user_id: string | null;
  is_edited: boolean;
  edited_at: string | null;
  is_recalled: boolean;
  moderation_hidden?: boolean;
  status: string;
  view_count?: number;
  via_bot_id?: string | null;
  sticker_id?: string | null;
  sticker?: { url: string; emoji: string | null } | null;
  created_at: string;
  attachment: {
    id: string;
    file_name: string;
    mime_type: string;
    file_size_bytes: number;
    kind: string;
    url: string;
    duration_ms?: number | null;
  } | null;
}

interface Peer {
  id: string;
  public_id: string;
  display_name: string;
}

function dayKey(iso: string): string {
  return new Date(iso).toDateString();
}

function datePillLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return '今天';
  if (d.toDateString() === new Date(now.getTime() - 86400000).toDateString()) return '昨天';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const LONG_MESSAGE = 600;

// Route A 简化版总开关：只保留一对一文字聊天。
// true 时隐藏通话 / 语音录音 / 文件上传 / 贴纸发送 / 频道订阅 / 群组管理
// 等入口；编辑（15 分钟内）/ 撤回（2 分钟内）/ 引用 / 转发 / 搜索 / 置顶 /
// 静音 / 归档 / 备注 / 拉黑按 Ma 的默认决定保留。代码与数据不删，改回 false 即恢复。
const SIMPLIFIED = true;

/** 按 (created_at, id) 合并两批消息：新批次优先去重，后按时间升序。 */
function mergeMessages(a: ChatMessage[], b: ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of [...a, ...b]) byId.set(m.id, m);
  return [...byId.values()].sort((x, y) =>
    x.created_at === y.created_at ? x.id.localeCompare(y.id) : x.created_at.localeCompare(y.created_at),
  );
}

export default function ChatWindow({
  conversationId,
  peer,
  me,
  initialUnread = 0,
  highlightId,
  convType,
  // D1：会话标题（群/频道取 conversations.title；1v1 为 null，用 peer 名）。
  title,
  // D2：订阅者经频道订阅关系打开频道时传入；此时不走需要成员身份的
  // 会话消息接口，改走频道帖子接口，且为只读（仅管理员可发帖）。
  channelId,
  viaChannelSubscription = false,
}: {
  conversationId: string;
  peer: Peer | null;
  me: Me | null;
  initialUnread?: number;
  highlightId?: string | null;
  convType?: string;
  title?: string | null;
  channelId?: string | null;
  viaChannelSubscription?: boolean;
}) {
  // D1：头栏标题解析：1v1 用对方名，群/频道用会话标题，Saved 用标题。
  const headerTitle = peer?.display_name || title || '会话';
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [editText, setEditText] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [typingUsers, setTypingUsers] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [searchResults, setSearchResults] = useState<ChatMessage[] | null>(null);
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);
  const [sending, setSending] = useState(false);
  const [conversations, setConversations] = useState<{ id: string; peer: Peer | null; title: string | null }[]>([]);
  const [forwardTarget, setForwardTarget] = useState<string>('');
  const [forwardFor, setForwardFor] = useState<ChatMessage | null>(null);
  const [reportFor, setReportFor] = useState<ChatMessage | null>(null);
  const [reportReason, setReportReason] = useState('spam');
  const [online, setOnline] = useState(false);
  const [showEmoji, setShowEmoji] = useState(false);
  const [headerMenu, setHeaderMenu] = useState(false);
  // B-12：历史“加载更多”：是否还有更早的消息（loadMore 用 oldest 的
  // (created_at, id) 作游标向后翻页）。
  const [hasMore, setHasMore] = useState(true);
  // Phase 2 wiring: active 1v1 call, channel info (subscribe button),
  // group management panel. Channel/group state is loaded in load().
  const [activeCall, setActiveCall] = useState<CallInfo | null>(null);
  const [callDirection, setCallDirection] = useState<'incoming' | 'outgoing'>('outgoing');
  const [channel, setChannel] = useState<{ id: string; subscriber_count: number; is_subscribed: boolean; is_owner: boolean } | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [groupIsAdmin, setGroupIsAdmin] = useState(false);
  const [showGroupPanel, setShowGroupPanel] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [chatFontSize, setChatFontSize] = useState('15px');
  const wsRef = useRef<WebSocket | null>(null);
  // D4 修复：WS 实例进 state（替代渲染时取 wsRef.current 的快照），
  // CallOverlay 的 ws prop 随之重渲染，挂载时为 null 也能在 WS 就绪后
  // 重新挂上信令监听（原 §6 风险 2 的竞态）。
  const [wsSocket, setWsSocket] = useState<WebSocket | null>(null);
  // D4 修复：me.id 的实时镜像 ref。WS effect 只依赖 conversationId，
  // 其闭包里的 me 在挂载时恒为 null（page.tsx fetchMe 是异步的），
  // 导致 call.ring 的 callee_id === me?.id 恒为 false（D4 根因，见报告）。
  const meIdRef = useRef<string | undefined>(me?.id);
  meIdRef.current = me?.id;
  // D4 调试开关（默认关闭）：localStorage mn-call-debug=1 时才打印
  // call.* 信令到达日志；平时零日志。
  const callDebugLog = (...args: unknown[]) => {
    try {
      if (localStorage.getItem('mn-call-debug') === '1') console.log('[MN-CALL-DEBUG]', ...args);
    } catch { /* ignore */ }
  };
  const typingTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const prevLenRef = useRef(0);
  const didHighlightRef = useRef(false);

  const senderName = useCallback(
    (id: string) => (id === me?.id ? '你' : id === peer?.id ? peer.display_name : '对方'),
    [me?.id, peer],
  );

  const load = useCallback(async () => {
    try {
      if (viaChannelSubscription && channelId) {
        // D2：订阅者不是 conversation_members，走频道帖子接口读帖
        //（GET /api/channels/[id]/posts 自带 canReadChannel 校验）。
        const data = await api<{ posts: ChatMessage[] }>(`/api/channels/${channelId}/posts?limit=50`);
        setMessages(data.posts);
        return;
      }
      const data = await api<{ messages: ChatMessage[] }>(`/api/conversations/${conversationId}/messages?limit=50`);
      // 与已加载的更早历史合并（不丢 loadMore 翻出的旧消息；新批次去重优先）。
      setMessages((prev) => (prev.length ? mergeMessages(data.messages, prev) : data.messages));
      setHasMore(data.messages.length === 50);
      await api(`/api/conversations/${conversationId}/read`, { method: 'POST' }).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    }
  }, [conversationId, viaChannelSubscription, channelId]);

  // B-12：加载更早的消息（游标 = 最旧一条的 (created_at, id)）。
  const loadMore = useCallback(async () => {
    const oldest = messages[0];
    if (!oldest) return;
    try {
      const data = await api<{ messages: ChatMessage[] }>(
        `/api/conversations/${conversationId}/messages?limit=50&before=${encodeURIComponent(oldest.created_at)}&before_id=${encodeURIComponent(oldest.id)}`,
      );
      setMessages((cur) => mergeMessages(data.messages, cur));
      setHasMore(data.messages.length === 50);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    }
  }, [conversationId, messages]);

  // Phase 2: channel conversations load their channel row (subscribe
  // button + subscriber count); group conversations resolve groupId.
  // Route A 简化版：不加载频道/群组信息（入口已隐藏）。
  useEffect(() => {
    if (SIMPLIFIED) {
      setChannel(null);
      setGroupId(null);
      setGroupIsAdmin(false);
      setShowGroupPanel(false);
      return;
    }
    if (convType === 'channel') {
      api<{ channels: { id: string; conversation_id: string; subscriber_count: number; is_subscribed: boolean; is_owner: boolean }[] }>('/api/channels')
        .then((d) => {
          const ch = (d.channels || []).find((c) => c.conversation_id === conversationId);
          setChannel(ch ? { id: ch.id, subscriber_count: ch.subscriber_count, is_subscribed: ch.is_subscribed, is_owner: ch.is_owner } : null);
        })
        .catch(() => setChannel(null));
    } else {
      setChannel(null);
    }
    if (convType === 'group') {
      api<{ group: { id: string; is_admin: boolean } }>(`/api/groups?conversation_id=${encodeURIComponent(conversationId)}`)
        .then((d) => { setGroupId(d.group?.id ?? null); setGroupIsAdmin(!!d.group?.is_admin); })
        .catch(() => { setGroupId(null); setGroupIsAdmin(false); });
    } else {
      setGroupId(null);
      setGroupIsAdmin(false);
      setShowGroupPanel(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, convType]);

  // 草稿：本机 localStorage，打开时恢复，发送后清除。
  useEffect(() => {
    try {
      const d = localStorage.getItem(`mn-draft-${conversationId}`) || '';
      if (d) setInput(d);
      const fs = localStorage.getItem('mn-chat-font-size');
      if (fs === '14px' || fs === '15px' || fs === '17px') setChatFontSize(fs);
    } catch { /* ignore */ }
    load();
    const iv = setInterval(load, 3000); // polling fallback (WS push is primary)
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  // 自动滚动：只滚动消息容器（不动整页，头栏始终可见）。
  // 首屏到底部；之后仅当用户已在底部附近，或新消息是自己发的，才跟随到底。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const grew = messages.length > prevLenRef.current;
    const lastMine = messages.length > 0 && messages[messages.length - 1].sender_id === me?.id;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (prevLenRef.current === 0 || (grew && (lastMine || nearBottom))) {
      el.scrollTop = el.scrollHeight;
    }
    prevLenRef.current = messages.length;
  }, [messages, me?.id]);

  // 全局搜索跳入：定位到指定消息并高亮。
  useEffect(() => {
    if (!highlightId || didHighlightRef.current || messages.length === 0) return;
    const el = document.getElementById(`msg-${highlightId}`);
    if (el) {
      didHighlightRef.current = true;
      el.scrollIntoView({ block: 'center' });
      el.classList.add('msg-flash');
      setTimeout(() => el.classList.remove('msg-flash'), 2600);
    }
  }, [highlightId, messages]);

  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    wsRef.current = ws;
    setWsSocket(ws);
    ws.onopen = () => {
      setOnline(true);
      ws.send(JSON.stringify({ event: 'subscribe', data: { conversation_id: conversationId } }));
    };
    ws.onclose = () => setOnline(false);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (typeof msg.event === 'string' && msg.event.startsWith('call.')) {
          callDebugLog('WS call event', { event: msg.event, call_id: msg.data?.call_id, callee_id: msg.data?.callee_id, meId: meIdRef.current ?? null });
        }
        if (msg.event === 'message.new' && msg.data?.message?.conversation_id === conversationId) {
          load();
        } else if ((msg.event === 'message.edit' || msg.event === 'message.recall') && msg.data?.message?.conversation_id === conversationId) {
          load();
        } else if (msg.event === 'typing.start' && msg.data?.conversation_id === conversationId && msg.data?.user_id !== meIdRef.current) {
          setTypingUsers((t) => (t.includes(msg.data.user_id) ? t : [...t, msg.data.user_id]));
          setTimeout(() => setTypingUsers((t) => t.filter((x) => x !== msg.data.user_id)), 4000);
        } else if (msg.event === 'typing.stop' && msg.data?.conversation_id === conversationId) {
          setTypingUsers((t) => t.filter((x) => x !== msg.data.user_id));
        } else if (msg.event === 'call.ring') {
          // N1：来电改由根布局的 GlobalCallListener 全局接听——本组件
          // 不再处理 call.ring，否则列表页与会话页会弹两个弹窗。
          // （本组件的 activeCall 自此只可能由头栏拨打按钮置为去电。）
        } else if (
          (msg.event === 'call.end' || msg.event === 'call.decline' || msg.event === 'call.missed') &&
          msg.data?.conversation_id === conversationId
        ) {
          setActiveCall((c) => (c && String(msg.data.call_id) === c.id ? null : c));
        }
      } catch { /* ignore */ }
    };
    return () => {
      setWsSocket(null);
      ws.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  const sendTyping = (start: boolean) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ event: start ? 'typing.start' : 'typing.stop', data: { conversation_id: conversationId } }));
    }
  };

  const autogrow = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(120, Math.max(40, ta.scrollHeight))}px`;
  };

  const onInputChange = (v: string) => {
    setInput(v);
    try { localStorage.setItem(`mn-draft-${conversationId}`, v); } catch { /* ignore */ }
    sendTyping(true);
    if (typingTimeout.current) clearTimeout(typingTimeout.current);
    typingTimeout.current = setTimeout(() => sendTyping(false), 3000);
  };

  useEffect(() => { autogrow(); }, [input, editText, editing]);

  const sendText = async () => {
    const text = editing ? editText.trim() : input.trim();
    if (!text || sending) return;
    setSending(true);
    setError('');
    try {
      if (editing) {
        const data = await api<{ message: ChatMessage }>(`/api/messages/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ body: text }),
        });
        setMessages((ms) => ms.map((m) => (m.id === editing.id ? data.message : m)));
        setEditing(null);
        setEditText('');
      } else {
        const clientId = crypto.randomUUID();
        const data = await api<{ message: ChatMessage }>(`/api/conversations/${conversationId}/messages`, {
          method: 'POST',
          body: JSON.stringify({
            client_message_id: clientId,
            type: 'text',
            body: text,
            reply_to_message_id: replyTo?.id ?? null,
          }),
        });
        setMessages((ms) => [...ms, data.message]);
        setInput('');
        try { localStorage.removeItem(`mn-draft-${conversationId}`); } catch { /* ignore */ }
        setReplyTo(null);
        setShowEmoji(false);
        sendTyping(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  // Phase 2: start a 1v1 call (direct conversations only). Signalling
  // itself is done by CallOverlay (WS offer/answer/ICE + REST lifecycle).
  const startCall = async (type: 'audio' | 'video') => {
    if (!peer || convType !== 'direct') return;
    setError('');
    try {
      const data = await api<{ call: CallInfo }>('/api/calls', {
        method: 'POST',
        body: JSON.stringify({ conversation_id: conversationId, callee_id: peer.id, type }),
      });
      setActiveCall(data.call);
      setCallDirection('outgoing');
    } catch (e) {
      setError(e instanceof Error ? e.message : '发起通话失败');
    }
  };

  // Phase 2: send a sticker message (POST /api/stickers/send).
  const sendSticker = async (stickerId: string) => {
    setError('');
    try {
      const data = await api<{ message: ChatMessage }>('/api/stickers/send', {
        method: 'POST',
        body: JSON.stringify({ conversation_id: conversationId, sticker_id: stickerId, client_message_id: crypto.randomUUID() }),
      });
      setMessages((ms) => [...ms, data.message]);
      setShowEmoji(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '发送贴纸失败');
    }
  };

  const sendMediaMessage = async (attachmentId: string, type: string, caption = '') => {
    const data = await api<{ message: ChatMessage }>(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ client_message_id: crypto.randomUUID(), type, body: caption, attachment_id: attachmentId }),
    });
    setMessages((ms) => [...ms, data.message]);
  };

  const uploadAndSend = async (file: File) => {
    setError('');
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('conversation_id', conversationId);
      const res = await fetch('/api/upload', { method: 'POST', credentials: 'include', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '上传失败');
      await sendMediaMessage(data.attachment.id, data.attachment.kind === 'audio' ? 'audio' : data.attachment.kind);
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败');
    }
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      mediaRef.current = rec;
      chunksRef.current = [];
      rec.ondataavailable = (e) => chunksRef.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        if (blob.size > 0) {
          const file = new File([blob], `voice-${Date.now()}.webm`, { type: blob.type });
          await uploadAndSend(file);
        }
      };
      rec.start();
      setRecording(true);
    } catch {
      setError('无法访问麦克风，请检查浏览器权限');
    }
  };

  const stopRecording = () => {
    mediaRef.current?.stop();
    setRecording(false);
  };

  const recall = async (m: ChatMessage) => {
    try {
      const data = await api<{ message: ChatMessage }>(`/api/messages/${m.id}/recall`, { method: 'POST' });
      setMessages((ms) => ms.map((x) => (x.id === m.id ? data.message : x)));
    } catch (e) {
      setError(e instanceof Error ? e.message : '撤回失败');
    }
  };

  const deleteForMe = async (m: ChatMessage) => {
    try {
      await api(`/api/messages/${m.id}`, { method: 'DELETE' });
      setMessages((ms) => ms.filter((x) => x.id !== m.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败');
    }
  };

  // 管理员删除群消息（2026-11-13 fix）：硬删群内任意成员的消息，
  // 服务端校验管理员身份，非管理员 403。
  const deleteGroupMessage = async (m: ChatMessage) => {
    if (!groupId) return;
    try {
      await api(`/api/groups/${groupId}/messages/${m.id}`, { method: 'DELETE' });
      setMessages((ms) => ms.filter((x) => x.id !== m.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败');
    }
  };

  const doSearch = async () => {
    if (!search.trim()) {
      setSearchResults(null);
      return;
    }
    const data = await api<{ messages: ChatMessage[] }>(
      `/api/messages/search?q=${encodeURIComponent(search)}&conversation_id=${conversationId}`,
    );
    setSearchResults(data.messages);
  };

  const jumpToMessage = (id: string) => {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('msg-flash');
    setTimeout(() => el.classList.remove('msg-flash'), 2600);
  };

  const openForward = async (m: ChatMessage) => {
    const data = await api<{ conversations: { id: string; peer: Peer | null; title: string | null }[] }>('/api/conversations');
    const list = data.conversations.filter((c) => c.id !== conversationId);
    // 转发目标增加 Saved Messages：会话 id 由 GET /api/users/me/saved-messages
    //（get-or-create）取得；失败时不阻塞转发框，只是不显示该目标。
    try {
      const saved = await api<{ conversation_id: string; title: string }>('/api/users/me/saved-messages');
      if (saved.conversation_id && saved.conversation_id !== conversationId && !list.some((c) => c.id === saved.conversation_id)) {
        list.unshift({ id: saved.conversation_id, peer: null, title: '🔖 Saved Messages' });
      } else if (saved.conversation_id && saved.conversation_id !== conversationId) {
        const idx = list.findIndex((c) => c.id === saved.conversation_id);
        if (idx >= 0) list[idx] = { ...list[idx], title: '🔖 Saved Messages' };
      }
    } catch { /* ignore */ }
    setConversations(list);
    setForwardFor(m);
    setForwardTarget(list.find((c) => c.id !== conversationId)?.id || '');
  };

  const doForward = async () => {
    if (!forwardFor || !forwardTarget) return;
    try {
      await api(`/api/messages/${forwardFor.id}/forward`, {
        method: 'POST',
        body: JSON.stringify({ conversation_id: forwardTarget }),
      });
      setForwardFor(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '转发失败');
    }
  };

  const doReport = async () => {
    if (!reportFor) return;
    try {
      await api('/api/reports', {
        method: 'POST',
        body: JSON.stringify({ target_type: 'message', target_id: reportFor.id, reason: reportReason }),
      });
      setReportFor(null);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '举报失败');
    }
  };

  const headerAction = async (kind: 'pin' | 'mute' | 'archive') => {
    setHeaderMenu(false);
    try {
      const data = await api<{ is_archived?: boolean }>(`/api/conversations/${conversationId}/${kind}`, { method: 'POST' });
      if (kind === 'archive') {
        // 归档状态同步进本机归档快照（与 ConversationList 共用键 mn-archived-v1），
        // 否则跳回 /chats 后列表组件无从得知该会话已归档（列表接口不返回 is_archived）。
        try {
          const key = 'mn-archived-v1';
          const map = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, unknown>;
          if (data.is_archived) {
            map[conversationId] = {
              id: conversationId,
              name: headerTitle,
              type: convType || 'direct',
              preview: null,
              time: null,
            };
          } else {
            delete map[conversationId];
          }
          localStorage.setItem(key, JSON.stringify(map));
        } catch { /* ignore */ }
        window.location.href = '/chats';
      }
    } catch {
      setError('后端接口尚未就绪，操作未保存（置顶 / 静音 / 归档接口由后端同事并行实现中）');
    }
  };

  const blockPeer = async () => {
    if (!peer) return;
    setHeaderMenu(false);
    if (!confirm(`确定拉黑 ${peer.display_name} 吗？`)) return;
    try {
      await api('/api/blocks', { method: 'POST', body: JSON.stringify({ blocked_id: peer.id }) });
      window.location.href = '/chats';
    } catch (e) {
      setError(e instanceof Error ? e.message : '拉黑失败');
    }
  };

  const renderBody = (m: ChatMessage) => {
    if (m.moderation_hidden) return <span className="italic text-text3">该消息正在审核中，已临时隐藏</span>;
    if (m.type === 'image' && m.attachment) {
      return (
        <a href={m.attachment.url} target="_blank" rel="noreferrer">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={m.attachment.url} alt={m.attachment.file_name} className="max-h-64 max-w-full rounded-lg" />
        </a>
      );
    }
    if (m.type === 'audio' && m.attachment) {
      return (
        <span className="flex items-center gap-2">
          🎤 <audio controls src={m.attachment.url} className="h-8 w-44" />
          {m.attachment.duration_ms ? <span className="text-xs">{Math.round(m.attachment.duration_ms / 1000)}s</span> : null}
        </span>
      );
    }
    if ((m.type === 'file' || m.type === 'video') && m.attachment) {
      return (
        <a href={m.attachment.url} target="_blank" rel="noreferrer" className="underline">
          📎 {m.attachment.file_name} ({Math.round(m.attachment.file_size_bytes / 1024)} KB)
        </a>
      );
    }
    // Phase 2: sticker messages render the sticker image; fall back to
    // the emoji character when the image URL is unavailable.
    if (m.type === 'sticker' && m.sticker) {
      return (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={m.sticker.url} alt={m.sticker.emoji ?? '贴纸'} className="h-32 w-32" />
      );
    }
    if (m.type === 'sticker') {
      return <span className="text-4xl">{m.sticker?.emoji ?? '😊'}</span>;
    }
    return <span className="whitespace-pre-wrap break-words">{m.body}</span>;
  };

  const receipt = (m: ChatMessage) => {
    if (m.sender_id !== me?.id) return null;
    if (m.status === 'read') return <span className="text-brand-text" title="已读">✓✓</span>;
    if (m.status === 'delivered') return <span title="已送达">✓✓</span>;
    return <span title="已发送">✓</span>;
  };

  const isMedia = (m: ChatMessage) => m.type !== 'text';
  const unreadDividerIndex = initialUnread > 0 ? Math.max(0, messages.length - initialUnread) : -1;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 头栏：固定在滚动容器之外（U-06） */}
      <header className="sticky top-0 z-10 flex shrink-0 items-center gap-3 border-b border-border bg-bg px-4 py-3">
        <Link href="/chats" className="text-text2 md:hidden" aria-label="返回会话列表">←</Link>
        {peer && (
          <span
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white"
            style={{ background: avatarColor(peer.display_name) }}
          >
            {initials(peer.display_name)}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">
            {convType === 'channel' && <span title="频道">📣 </span>}
            {headerTitle}
          </div>
          <div className="truncate text-xs text-text3">
            {peer ? `${peer.public_id} · ` : convType === 'group' ? '群组 · ' : convType === 'channel' ? '频道 · ' : convType === 'saved' ? '收藏消息 · ' : ''}{online ? '已连接（实时）' : '连接中…'} · 传输加密，端到端加密建设中
          </div>
        </div>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && doSearch()}
          placeholder="搜索消息…"
          className="hidden w-44 rounded-full bg-bg3 px-3 py-1.5 text-sm outline-none sm:block"
        />
        <button onClick={doSearch} className="hidden rounded-full bg-bg3 px-3 py-1.5 text-sm sm:block">搜索</button>
        {/* Phase 2: 1v1 call buttons (direct only) / channel subscribe / group management — Route A 简化版全部隐藏 */}
        {!SIMPLIFIED && convType === 'direct' && peer && (
          <>
            <button onClick={() => startCall('audio')} title="语音通话" aria-label="语音通话" className="rounded-full bg-bg3 px-2.5 py-1.5">📞</button>
            <button onClick={() => startCall('video')} title="视频通话" aria-label="视频通话" className="rounded-full bg-bg3 px-2.5 py-1.5">📹</button>
          </>
        )}
        {!SIMPLIFIED && convType === 'channel' && channel && (
          <ChannelSubscribeButton
            key={channel.id + String(channel.is_subscribed)}
            channelId={channel.id}
            initialSubscribed={channel.is_subscribed}
            isOwner={channel.is_owner}
            initialCount={channel.subscriber_count}
            onChange={(subscribed, count) => setChannel((c) => (c ? { ...c, is_subscribed: subscribed, subscriber_count: count } : c))}
          />
        )}
        {!SIMPLIFIED && convType === 'group' && groupId && (
          <button onClick={() => setShowGroupPanel(true)} className="hidden rounded-full bg-bg3 px-3 py-1.5 text-sm sm:block">群组管理</button>
        )}
        <div className="relative">
          <button onClick={() => setHeaderMenu((v) => !v)} className="rounded-full bg-bg3 px-2.5 py-1.5" aria-label="更多操作">⋯</button>
          {headerMenu && (
            <div className="absolute right-0 top-10 z-20 flex w-44 flex-col rounded-[10px] border border-border bg-bg p-1 text-sm shadow-lg">
              <button className="rounded-lg px-3 py-2 text-left hover:bg-bg3" onClick={() => headerAction('pin')}>置顶会话</button>
              <button className="rounded-lg px-3 py-2 text-left hover:bg-bg3" onClick={() => headerAction('mute')}>静音通知</button>
              <button className="rounded-lg px-3 py-2 text-left hover:bg-bg3" onClick={() => headerAction('archive')}>归档会话</button>
              {peer && <button className="rounded-lg px-3 py-2 text-left text-danger hover:bg-bg3" onClick={blockPeer}>拉黑对方</button>}
            </div>
          )}
        </div>
      </header>

      {searchResults && (
        <div className="shrink-0 border-b border-border bg-bg2 px-4 py-2 text-sm">
          搜索到 {searchResults.length} 条
          <button className="ml-3 text-brand-text" onClick={() => setSearchResults(null)}>清除</button>
          <ul className="mt-1 max-h-32 overflow-y-auto">
            {searchResults.map((m) => (
              <li key={m.id}>
                <button
                  className="block w-full truncate py-0.5 text-left text-text2 hover:text-brand-text"
                  onClick={() => { setSearchResults(null); jumpToMessage(m.id); }}
                >
                  {timeLabel(m.created_at)} · {m.body?.slice(0, 80)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 消息区：唯一滚动容器 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4" style={{ '--chat-font-size': chatFontSize } as React.CSSProperties}>
        {messages.length === 0 && (
          <div className="py-10 text-center text-text3">
            <p className="text-lg">👋 这是你们的第一次对话</p>
            <p className="mt-1 text-sm">打个招呼吧。消息支持引用、转发、编辑（15 分钟内）与撤回（2 分钟内）。</p>
          </div>
        )}
        {messages.length > 0 && hasMore && (
          <div className="mb-2 flex justify-center">
            <button onClick={loadMore} className="rounded-full bg-bg3 px-4 py-1.5 text-sm text-text2">加载更早的消息</button>
          </div>
        )}
        <ul className="flex flex-col gap-1">
          {messages.map((m, idx) => {
            const mine = m.sender_id === me?.id;
            const showDate = idx === 0 || dayKey(m.created_at) !== dayKey(messages[idx - 1].created_at);
            const showUnread = idx === unreadDividerIndex && !mine;
            const longText = m.type === 'text' && (m.body?.length || 0) > LONG_MESSAGE;
            const isCollapsed = longText && (collapsed[m.id] !== false);
            return (
              <li key={m.id} id={`msg-${m.id}`} className="scroll-mt-20 rounded-[10px]">
                {showDate && (
                  <div className="my-3 flex justify-center">
                    <span className="rounded-full bg-pill-bg px-3 py-1 text-[13px] text-white">{datePillLabel(m.created_at)}</span>
                  </div>
                )}
                {showUnread && (
                  <div className="my-2 flex items-center gap-2">
                    <span className="h-px flex-1 bg-brand/40" />
                    <span className="rounded-full bg-brand px-2 py-0.5 text-xs font-semibold text-on-brand">未读消息</span>
                    <span className="h-px flex-1 bg-brand/40" />
                  </div>
                )}
                {m.is_recalled ? (
                  /* 撤回：居中灰色 pill 系统消息（U-11） */
                  <div className="my-1 flex justify-center">
                    <span className="rounded-full bg-bg3 px-3 py-1 text-xs text-text2">
                      {mine ? '你撤回了一条消息' : '对方撤回了一条消息'}
                    </span>
                  </div>
                ) : (
                  <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[75%] rounded-[14px] px-3 py-2 ${
                        mine ? 'rounded-br-[4px] bg-bubble-own text-text1' : 'rounded-bl-[4px] bg-bubble-other text-text1'
                      }`}
                    >
                      {m.forwarded_from_message_id && (
                        <div className="mb-1 text-xs font-semibold text-brand-text">
                          ↩ 转发自 {m.forwarded_from_user_id ? senderName(m.forwarded_from_user_id) : '原作者'}
                        </div>
                      )}
                      {m.reply_to && (
                        <button
                          onClick={() => jumpToMessage(m.reply_to!.id)}
                          className="mb-1 block w-full rounded-lg border-l-[3px] border-brand bg-bg3/60 px-2 py-1 text-left text-xs"
                          title="点击跳转到原消息"
                        >
                          <span className="font-semibold text-brand-text">{senderName(m.reply_to.sender_id)}</span>
                          <span className="block truncate text-text2">
                            {m.reply_to.is_recalled ? '原消息已撤回' : (m.reply_to.body || '[媒体消息]').slice(0, 60)}
                          </span>
                        </button>
                      )}
                      <div className="chat-text leading-relaxed">
                        {longText && isCollapsed ? (
                          <span className="line-clamp-6 whitespace-pre-wrap break-words">{m.body}</span>
                        ) : (
                          renderBody(m)
                        )}
                        {!isMedia(m) && (
                          <span className="float-right ml-2 mt-3 text-[11px] text-text3">
                            {convType === 'channel' && <ChannelPostViews viewCount={m.view_count ?? 0} className="mr-1 text-[11px] text-text2" />}
                            {timeLabel(m.created_at)}
                            {m.is_edited && <span className="ml-1">已编辑</span>}
                            {receipt(m)}
                          </span>
                        )}
                      </div>
                      {longText && (
                        <button onClick={() => setCollapsed((s) => ({ ...s, [m.id]: !isCollapsed }))} className="mt-1 text-xs font-semibold text-brand-text">
                          {isCollapsed ? '展开全文' : '收起'}
                        </button>
                      )}
                      {isMedia(m) && (
                        <div className="mt-1 flex items-center justify-end gap-2 text-[11px] text-text3">
                          {convType === 'channel' && <ChannelPostViews viewCount={m.view_count ?? 0} className="text-[11px] text-text2" />}
                          <span>{timeLabel(m.created_at)}</span>
                          {m.is_edited && <span>已编辑</span>}
                          {receipt(m)}
                        </div>
                      )}
                      {!viaChannelSubscription && (
                      <div className="flex justify-end">
                        <button onClick={() => setMenuFor(menuFor === m.id ? null : m.id)} className="rounded px-1 text-xs text-text3 hover:bg-black/10" aria-label="消息操作">⋯</button>
                      </div>
                      )}
                      {menuFor === m.id && (
                        <div className="mt-1 flex flex-wrap gap-1 text-xs">
                          <button className="rounded-full bg-bg3 px-2 py-1 text-text1" onClick={() => { setReplyTo(m); setMenuFor(null); }}>回复</button>
                          {mine && !m.is_recalled && (
                            <>
                              <button className="rounded-full bg-bg3 px-2 py-1 text-text1" onClick={() => { setEditing(m); setEditText(m.body || ''); setMenuFor(null); }}>编辑</button>
                              <button className="rounded-full bg-bg3 px-2 py-1 text-text1" onClick={() => { recall(m); setMenuFor(null); }}>撤回</button>
                              <button className="rounded-full bg-bg3 px-2 py-1 text-text1" onClick={() => { deleteForMe(m); setMenuFor(null); }}>删除</button>
                            </>
                          )}
                          {!mine && convType === 'group' && groupIsAdmin && !m.is_recalled && (
                            <button className="rounded-full bg-bg3 px-2 py-1 text-danger" onClick={() => { deleteGroupMessage(m); setMenuFor(null); }}>删除（管理员）</button>
                          )}
                          <button className="rounded-full bg-bg3 px-2 py-1 text-text1" onClick={() => { openForward(m); setMenuFor(null); }}>转发</button>
                          {!mine && (
                            <button className="rounded-full bg-bg3 px-2 py-1 text-text1" onClick={() => { setReportFor(m); setMenuFor(null); }}>举报</button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {typingUsers.length > 0 && <p className="mt-2 text-xs text-text3">对方正在输入…</p>}
      </div>

      {error && (
        <div className="shrink-0 border-t border-border bg-bg2 px-4 py-2 text-sm text-danger">
          {error} <button className="ml-2 underline" onClick={() => setError('')}>关闭</button>
        </div>
      )}

      {/* 输入区（U-12）：圆角输入框 + 附件/贴纸 + 话筒/发送切换。
          D2：订阅者只读——仅频道管理员可发帖，不渲染输入区，改显示提示。 */}
      {viaChannelSubscription ? (
        <div className="shrink-0 border-t border-border px-4 py-3 text-sm text-text3">
          仅频道管理员可发帖，订阅者可阅读帖子。
        </div>
      ) : (
      <div className="shrink-0 border-t border-border px-4 py-3">
        {replyTo && (
          <div className="mb-2 flex items-center justify-between rounded-lg border-l-[3px] border-brand bg-bg2 px-3 py-1.5 text-sm">
            <span className="truncate">回复 {senderName(replyTo.sender_id)}：{(replyTo.body || '[媒体消息]').slice(0, 60)}</span>
            <button onClick={() => setReplyTo(null)}>✕</button>
          </div>
        )}
        {editing && (
          <div className="mb-2 flex items-center justify-between rounded-lg bg-bg2 px-3 py-1.5 text-sm">
            <span>正在编辑消息（15 分钟内有效）</span>
            <button onClick={() => { setEditing(null); setEditText(''); }}>取消</button>
          </div>
        )}
        {showEmoji && !SIMPLIFIED && <EmojiPanel onInsert={(t) => { if (editing) setEditText((v) => v + t); else onInputChange(input + t); }} onClose={() => setShowEmoji(false)} onSendSticker={sendSticker} />}
        <div className="flex items-end gap-2">
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadAndSend(f);
              e.target.value = '';
            }}
          />
          {/* Route A 简化版：隐藏文件上传与表情/贴纸入口 */}
          {!SIMPLIFIED && <button onClick={() => fileRef.current?.click()} title="发送图片/文件" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-bg3 text-lg">📎</button>}
          {!SIMPLIFIED && (
          <button
            onClick={() => setShowEmoji((v) => !v)}
            title="表情与贴纸"
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-lg ${showEmoji ? 'bg-brand text-on-brand' : 'bg-bg3'}`}
          >
            😊
          </button>
          )}
          <textarea
            ref={textareaRef}
            value={editing ? editText : input}
            onChange={(e) => (editing ? setEditText(e.target.value) : onInputChange(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendText();
              }
            }}
            rows={1}
            placeholder="输入消息…"
            title="输入消息（Enter 发送，Shift+Enter 换行）"
            className="min-h-[40px] min-w-0 flex-1 resize-none rounded-[18px] bg-bg3 px-3 py-2.5 text-[15px] outline-none"
          />
          {editing ? (
            <button onClick={sendText} disabled={sending} className="flex h-10 shrink-0 items-center rounded-full bg-brand px-4 font-semibold text-on-brand disabled:opacity-50">
              保存
            </button>
          ) : input.trim() ? (
            <button onClick={sendText} disabled={sending} aria-label="发送" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand text-lg text-on-brand disabled:opacity-50">
              ➤
            </button>
          ) : !SIMPLIFIED ? (
            <button
              onClick={recording ? stopRecording : startRecording}
              title={recording ? '停止录音并发送' : '语音消息'}
              aria-label="语音消息"
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-lg ${recording ? 'bg-danger text-white' : 'bg-bg3'}`}
            >
              🎤
            </button>
          ) : null}
        </div>
        {recording && <span className="mt-1 block text-xs text-danger">录音中…再点一次发送</span>}
      </div>
      )}

      {/* Forward dialog */}
      {forwardFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-bg p-5 shadow-xl">
            <h3 className="font-semibold">转发消息到…</h3>
            <select value={forwardTarget} onChange={(e) => setForwardTarget(e.target.value)} className="mt-3 w-full rounded-lg bg-bg3 px-3 py-2 outline-none">
              {conversations.map((c) => (
                <option key={c.id} value={c.id}>{c.peer?.display_name || c.title || c.id.slice(0, 8)}</option>
              ))}
            </select>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setForwardFor(null)} className="rounded-full bg-bg3 px-4 py-2">取消</button>
              <button onClick={doForward} className="rounded-full bg-brand px-4 py-2 text-on-brand">转发</button>
            </div>
          </div>
        </div>
      )}

      {/* Phase 2: active 1v1 call overlay — 去电专用（outgoing only）。
          N1：来电由根布局 GlobalCallListener 全局接听；此处加
          callDirection === 'outgoing' 硬性二选一，同一来电只弹一个弹窗。
          Route A 简化版：通话入口已隐藏，overlay 不再渲染。 */}
      {!SIMPLIFIED && activeCall && me && callDirection === 'outgoing' && (
        <CallOverlay
          call={activeCall}
          meId={me.id}
          peer={peer ? { id: peer.id, display_name: peer.display_name } : null}
          direction={callDirection}
          ws={wsSocket}
          onClose={() => setActiveCall(null)}
        />
      )}

      {/* Phase 2: group management drawer (group conversations only) — Route A 简化版隐藏 */}
      {!SIMPLIFIED && showGroupPanel && groupId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-bg p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-semibold">群组管理</h3>
              <button onClick={() => setShowGroupPanel(false)} className="rounded-full bg-bg3 px-2.5 py-1" aria-label="关闭">✕</button>
            </div>
            <GroupPanel groupId={groupId} />
          </div>
        </div>
      )}

      {/* Report dialog */}
      {reportFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-bg p-5 shadow-xl">
            <h3 className="font-semibold">举报这条消息</h3>
            <p className="mt-1 text-sm text-text2">举报进入人工审核队列，不会仅凭举报数量自动封禁。</p>
            <select value={reportReason} onChange={(e) => setReportReason(e.target.value)} className="mt-3 w-full rounded-lg bg-bg3 px-3 py-2 outline-none">
              <option value="spam">垃圾广告</option>
              <option value="harassment">骚扰</option>
              <option value="violence">暴力</option>
              <option value="pornography">色情</option>
              <option value="fraud">诈骗</option>
              <option value="illegal">违法</option>
              <option value="other">其他</option>
            </select>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setReportFor(null)} className="rounded-full bg-bg3 px-4 py-2">取消</button>
              <button onClick={doReport} className="rounded-full bg-brand px-4 py-2 text-on-brand">提交举报</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
