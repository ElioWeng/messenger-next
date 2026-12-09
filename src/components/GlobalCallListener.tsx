'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, fetchMe, type Me } from '@/lib/client';
import CallOverlay, { type CallInfo, type CallPeer } from './CallOverlay';

/* N1 修复：应用级来电监听（挂在根布局，全站只一份）。
   根因见 N1_FIX_REPORT.md：CallOverlay 只挂在 ChatWindow 内，被叫方停在
   /chats 列表页（或别的会话/频道/群组页）时没有任何来电 UI，通话一直
   ringing 直到 30 秒未接 sweeper 或主叫挂断。
   本组件只负责“来电”（incoming）：去电仍由 ChatWindow 头栏按钮发起、
   其 CallOverlay 只渲染 outgoing（见 ChatWindow.tsx），两者二选一，
   同一来电永远只弹一个弹窗。
   信令复用现有通道，不另起一套：同一条 /ws（服务端建连即自动订阅用户
   全部成员会话，见 server.js），生命周期仍走 REST + 500ms 轮询器广播
   （call.ring/end/decline/missed），SDP/ICE 仍由 CallOverlay 经同一 WS 中继。
   未登录时不建 WS、不渲染弹窗：fetchMe 为 null 时只轮询鉴权状态；
   登录后才建连；登出（鉴权复查变 null）时立即断开 WS 并清掉来电态。
   D4 的 meIdRef 模式原样复用：me 是异步取到的，闭包里的 me 在挂载时
   为 null，call.ring 的 callee 判定必须用每渲染同步的 ref。 */

export default function GlobalCallListener() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [incomingCall, setIncomingCall] = useState<CallInfo | null>(null);
  const [callerPeer, setCallerPeer] = useState<CallPeer | null>(null);
  const [wsSocket, setWsSocket] = useState<WebSocket | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  // D4 模式：me.id 的实时镜像 ref（见 ChatWindow.tsx:135-136）。
  const meIdRef = useRef<string | undefined>(me?.id);
  meIdRef.current = me?.id;
  const callDebugLog = (...args: unknown[]) => {
    try {
      if (localStorage.getItem('mn-call-debug') === '1') console.log('[MN-CALL-DEBUG]', ...args);
    } catch { /* ignore */ }
  };

  // 鉴权状态：挂载时取一次；未登录则每 5 秒轮询（登录是客户端跳转，
  // 根布局不重挂，须靠轮询发现登录完成）；已登录后每 30 秒 + 切回
  // 前台时复查一次，登出后立即断开 WS、清掉来电态。
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const m = await fetchMe();
      if (!alive) return;
      setMe((prev) => {
        if (!m && prev) {
          // 登出：断开 WS，清来电。
          try { wsRef.current?.close(); } catch { /* ignore */ }
          wsRef.current = null;
          setWsSocket(null);
          setIncomingCall(null);
          setCallerPeer(null);
        }
        return m;
      });
    };
    check();
    const iv = setInterval(() => {
      // 未登录时勤查（等登录），已登录时 30 秒复查一次即可。
      check();
    }, 30000);
    const fastIv = setInterval(() => {
      if (!meIdRef.current) check();
    }, 5000);
    const onFocus = () => check();
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      clearInterval(iv);
      clearInterval(fastIv);
      window.removeEventListener('focus', onFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 唯一的一份全局 WS：登录后建连，登出/卸载时关闭。
  useEffect(() => {
    if (!me) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    wsRef.current = ws;
    setWsSocket(ws);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (typeof msg.event === 'string' && msg.event.startsWith('call.')) {
          callDebugLog('WS call event (global)', { event: msg.event, call_id: msg.data?.call_id, callee_id: msg.data?.callee_id, meId: meIdRef.current ?? null });
        }
        if (msg.event === 'call.ring' && msg.data?.callee_id === meIdRef.current) {
          // 来电：只接属于自己的 ring；同 call_id 重复广播只保留一份。
          const call: CallInfo = {
            id: String(msg.data.call_id),
            conversation_id: String(msg.data.conversation_id),
            caller_id: String(msg.data.caller_id),
            callee_id: String(msg.data.callee_id),
            type: msg.data.type === 'video' ? 'video' : 'audio',
            status: 'ringing',
          };
          setIncomingCall((prev) => (prev && prev.id === call.id ? prev : call));
          // 主叫方显示名：会话列表里取 peer；先弹出来电框，名字随后补
          // （CallOverlay 无 peer 时显示“对方”，不阻塞弹窗）。
          setCallerPeer(null);
          api<{ conversations: { id: string; peer: CallPeer | null }[] }>('/api/conversations')
            .then((d) => {
              const conv = (d.conversations || []).find((c) => c.id === call.conversation_id);
              if (conv?.peer) setCallerPeer({ id: conv.peer.id, display_name: conv.peer.display_name });
            })
            .catch(() => { /* 名字取不到就显示“对方”，不影响接听 */ });
        } else if (
          (msg.event === 'call.end' || msg.event === 'call.decline' || msg.event === 'call.missed') &&
          msg.data?.call_id
        ) {
          setIncomingCall((c) => (c && String(msg.data.call_id) === c.id ? null : c));
          // 同一时刻只可能有一通来电（服务端 busy guard：POST /api/calls
          // 任一方在通话中即 409 CALL_BUSY），结束时直接清名字即可。
          setCallerPeer(null);
        }
      } catch { /* ignore */ }
    };
    return () => {
      setWsSocket(null);
      wsRef.current = null;
      ws.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.id]);

  // 接听后进入对应会话的通话界面：根布局不随导航重挂，弹窗状态保留，
  // CallOverlay 继续走同一份全局 WS 做 SDP/ICE 信令。
  const onAccepted = (convId: string) => {
    try {
      router.push(`/chats/${convId}`);
    } catch { /* 跳转失败也不影响通话本身（弹窗仍在） */ }
  };

  if (!me || !incomingCall) return null;
  return (
    <CallOverlay
      call={incomingCall}
      meId={me.id}
      peer={callerPeer}
      direction="incoming"
      ws={wsSocket}
      onClose={() => {
        setIncomingCall(null);
        setCallerPeer(null);
      }}
      onAccepted={() => onAccepted(incomingCall.conversation_id)}
    />
  );
}
