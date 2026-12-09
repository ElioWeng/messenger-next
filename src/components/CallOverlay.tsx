'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, avatarColor, initials } from '@/lib/client';
import { RTC_CONFIG } from '@/lib/rtc-config';

/* 1v1 通话界面（Phase 2，本地 P2P WebRTC）：
   - 来电弹窗（接听 / 拒接）、去电等待（对方振铃中 / 取消）、通话中
     （静音、摄像头开关、屏幕共享、挂断、通话计时、对方头像/名称）。
   - 媒体：浏览器原生 RTCPeerConnection + getUserMedia（不引任何 SDK）。
     音频通话 type='audio' 只采麦克风；视频通话 type='video' 采摄像头
     （默认 720p，弱网由 WebRTC 自适应降档）。
   - 信令：SDP offer/answer + ICE 经同一 WS 连接（/ws）中继，信令消息
     须先经服务端鉴权 + 会话成员校验（server.js call.* 分支）；生命周期
     （接听/拒接/挂断）走 REST 持久化，500ms 轮询器再广播 call.* 事件。
   - 屏幕共享：getDisplayMedia，如浏览器不支持或用户拒绝则报错并列为
     未实现（见 CALLS_REPORT.md），不伪造共享画面。
   - 加密说明：媒体为 DTLS-SRTP 传输加密，不是端到端加密；界面只写
     “传输加密，端到端加密建设中”，不出现任何 E2EE 已支持的文案/图标。
   - 本组件不挂载到任何页面：ChatWindow 集成由协调员按
     CALLS_REPORT.md 末尾的集成说明接线（本工作流禁改 ChatWindow）。
     N1 更新：来电改由根布局挂载的 GlobalCallListener 全局接听
     （incoming）；ChatWindow 只保留去电（outgoing），两者二选一，
     同一来电只弹一个弹窗。 */

export interface CallInfo {
  id: string;
  conversation_id: string;
  caller_id: string;
  callee_id: string;
  type: 'audio' | 'video';
  status: string;
}

export interface CallPeer {
  id: string;
  display_name: string;
}

type Phase = 'ringing' | 'ongoing' | 'ended';

function fmtElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function CallOverlay({
  call,
  meId,
  peer,
  direction,
  ws,
  onClose,
  // N1：接听后的回调（全局监听用它跳到对应会话；ChatWindow 的去电
  // 不传，行为不变）。
  onAccepted,
}: {
  call: CallInfo;
  meId: string;
  peer: CallPeer | null;
  direction: 'incoming' | 'outgoing';
  ws: WebSocket | null;
  onClose: () => void;
  onAccepted?: () => void;
}) {
  const isVideo = call.type === 'video';
  const [phase, setPhase] = useState<Phase>('ringing');
  const [elapsed, setElapsed] = useState(0);
  const [muted, setMuted] = useState(false);
  const [cameraOn, setCameraOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState('');
  const [error, setError] = useState('');
  const [remoteReady, setRemoteReady] = useState(false);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const closedRef = useRef(false);
  // 2026-11-13 fix：远端 ICE 候选排队。主叫方在 setLocalDescription 后
  // 立即开始 trickle 候选，而被叫方建连接（getUserMedia + REST 接听 +
  // 500ms 轮询广播）要晚几百毫秒才就绪；旧代码在 pc 不存在或
  // remoteDescription 未设置时直接丢弃候选，addIceCandidate 在远端
  // 描述未设置时还会抛错并弹“信令处理失败”。快网下双方候选可能全被
  // 丢弃，导致信令通、媒体黑屏。改为先排队，远端描述就绪后按序补发；
  // 单个候选失败只忽略，不弹错（不影响其余候选）。
  // 注意：本沙箱 UDP 被拦截，媒体仍无法接通（见 FINAL_FIX_REPORT）；
  // 本修复只消除代码层的丢弃，不声称已接通。
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const flushPendingIce = useCallback(async () => {
    const pc = pcRef.current;
    if (!pc || !pc.remoteDescription) return;
    const queued = pendingIceRef.current;
    pendingIceRef.current = [];
    for (const c of queued) {
      try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch { /* ignore one bad candidate */ }
    }
  }, []);
  const phaseRef = useRef<Phase>('ringing');
  phaseRef.current = phase;

  const cleanup = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    try { pcRef.current?.close(); } catch { /* ignore */ }
    pcRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => () => cleanup(), [cleanup]);

  // 通话计时：从接通（ongoing）开始计。
  useEffect(() => {
    if (phase !== 'ongoing') return;
    if (startedAtRef.current == null) startedAtRef.current = Date.now();
    const iv = setInterval(() => {
      setElapsed(Math.floor((Date.now() - (startedAtRef.current ?? Date.now())) / 1000));
    }, 1000);
    return () => clearInterval(iv);
  }, [phase]);

  // 振铃与通话中是两个不同的 <video> 元素：切 phase 后把本地流重新挂到
  // 新元素上，否则本地小窗会黑屏。
  useEffect(() => {
    if (localVideoRef.current && streamRef.current) {
      localVideoRef.current.srcObject = streamRef.current;
    }
  }, [phase]);

  const sendSignal = useCallback(
    (event: string, data: Record<string, unknown>) => {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({ event, data: { call_id: call.id, conversation_id: call.conversation_id, ...data } }));
      }
    },
    [ws, call.id, call.conversation_id],
  );

  /** Build the peer connection, attach local media, wire ontrack/ICE. */
  const startPeer = useCallback(
    async (isCaller: boolean) => {
      if (typeof RTCPeerConnection === 'undefined') {
        setError('当前浏览器不支持 WebRTC，无法通话');
        return;
      }
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: isVideo ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
        });
      } catch {
        setError(isVideo ? '无法访问摄像头/麦克风，请检查浏览器权限' : '无法访问麦克风，请检查浏览器权限');
        return;
      }
      streamRef.current = stream;
      cameraTrackRef.current = stream.getVideoTracks()[0] ?? null;
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcRef.current = pc;
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      pc.ontrack = (ev) => {
        const [remote] = ev.streams;
        if (!remote) return;
        setRemoteReady(true);
        if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remote;
        if (remoteAudioRef.current) remoteAudioRef.current.srcObject = remote;
      };
      pc.onicecandidate = (ev) => {
        // null candidate = end-of-candidates, relayed as well (server allows it).
        sendSignal('call.ice', { candidate: ev.candidate ? ev.candidate.toJSON() : null });
      };
      try {
        if (isCaller) {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          sendSignal('call.offer', { sdp: { type: offer.type, sdp: offer.sdp } });
        }
      } catch {
        setError('建立通话连接失败，请挂断重试');
      }
    },
    [isVideo, sendSignal],
  );

  // WS 信令入站：offer / answer / ice / 对端挂断。addEventListener 而非
  // 覆盖 ws.onmessage，与 ChatWindow 的消息监听共存。
  useEffect(() => {
    if (!ws) return;
    const onMsg = async (ev: MessageEvent) => {
      let msg: { event?: string; data?: Record<string, unknown> };
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      const data = msg.data ?? {};
      if (data.call_id !== call.id) return;
      const pc = pcRef.current;
      try {
        if (msg.event === 'call.offer' && !pc) {
          // 被叫方：收到 offer 后才建连接并回 answer。
          await startPeer(false);
          const p2 = pcRef.current;
          if (!p2) return;
          await p2.setRemoteDescription(new RTCSessionDescription(data.sdp as RTCSessionDescriptionInit));
          const answer = await p2.createAnswer();
          await p2.setLocalDescription(answer);
          sendSignal('call.answer', { sdp: { type: answer.type, sdp: answer.sdp } });
          // 远端描述已就绪：把 offer 到达前排队的候选补发。
          await flushPendingIce();
        } else if (msg.event === 'call.answer' && pc) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp as RTCSessionDescriptionInit));
          await flushPendingIce();
        } else if (msg.event === 'call.ice' && data.candidate) {
          const cand = data.candidate as RTCIceCandidateInit;
          if (pc && pc.remoteDescription) {
            try { await pc.addIceCandidate(new RTCIceCandidate(cand)); } catch { /* ignore one bad candidate */ }
          } else {
            // pc 未建好或远端描述未设置：排队，等远端描述就绪后补发
            //（旧代码直接丢弃，是快网下媒体黑屏的成因之一）。
            pendingIceRef.current.push(cand);
          }
        } else if (msg.event === 'call.accept' && direction === 'outgoing' && phaseRef.current === 'ringing') {
          setPhase('ongoing');
          await startPeer(true);
        } else if (
          msg.event === 'call.end' || msg.event === 'call.decline' || msg.event === 'call.missed' ||
          (msg.event === 'call.busy' && direction === 'outgoing')
        ) {
          if (msg.event === 'call.busy') setError('对方正在通话中');
          setPhase('ended');
          cleanup();
          setTimeout(onClose, 1200);
        }
      } catch {
        setError('信令处理失败，通话可能无法接通');
      }
    };
    ws.addEventListener('message', onMsg);
    return () => ws.removeEventListener('message', onMsg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, call.id]);

  const accept = async () => {
    try {
      await api(`/api/calls/${call.id}/accept`, { method: 'POST' });
      setPhase('ongoing');
      // N1：接听成功后通知挂载方（全局监听借此跳到对应会话；去电不传）。
      onAccepted?.();
      // 被叫方不主动发 offer：等主叫方 offer 到达后再建连接（见上面
      // call.offer 分支）。若主叫方已先发 offer 而本端尚未建连接，offer
      // 分支会在 startPeer 后处理；此处不再重复建连接。
    } catch (e) {
      setError(e instanceof Error ? e.message : '接听失败');
    }
  };

  const decline = async () => {
    try { await api(`/api/calls/${call.id}/decline`, { method: 'POST' }); } catch { /* ignore */ }
    setPhase('ended');
    cleanup();
    onClose();
  };

  const hangup = async () => {
    try { await api(`/api/calls/${call.id}/end`, { method: 'POST' }); } catch { /* ignore */ }
    setPhase('ended');
    cleanup();
    onClose();
  };

  const toggleMute = () => {
    const next = !muted;
    streamRef.current?.getAudioTracks().forEach((t) => { t.enabled = !next; });
    setMuted(next);
  };

  const toggleCamera = () => {
    const next = !cameraOn;
    cameraTrackRef.current && (cameraTrackRef.current.enabled = next);
    streamRef.current?.getVideoTracks().forEach((t) => { t.enabled = next; });
    setCameraOn(next);
  };

  /** 屏幕共享：getDisplayMedia。不可用时报错并标记未实现，不伪造画面。 */
  const toggleShare = async () => {
    if (sharing) {
      // 停止共享：恢复摄像头轨道。
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender && cameraTrackRef.current) {
        try { await sender.replaceTrack(cameraTrackRef.current); } catch { /* ignore */ }
      }
      setSharing(false);
      return;
    }
    const md = navigator.mediaDevices as MediaDevices & { getDisplayMedia?: (c?: DisplayMediaStreamOptions) => Promise<MediaStream> };
    if (typeof md.getDisplayMedia !== 'function') {
      setShareError('当前浏览器不支持屏幕共享（getDisplayMedia 不可用）');
      return;
    }
    try {
      const screen = await md.getDisplayMedia({ video: true });
      const track = screen.getVideoTracks()[0];
      if (!track) throw new Error('no screen track');
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(track);
      track.onended = () => {
        const s2 = pcRef.current?.getSenders().find((x) => x.track?.kind === 'video');
        if (s2 && cameraTrackRef.current) s2.replaceTrack(cameraTrackRef.current).catch(() => {});
        setSharing(false);
      };
      setSharing(true);
      setShareError('');
    } catch {
      setShareError('屏幕共享未启动（浏览器不支持或你取消了选择）');
    }
  };

  const peerName = peer?.display_name || '对方';
  const statusText =
    phase === 'ended' ? '通话已结束'
    : direction === 'incoming' && phase === 'ringing' ? `来电 · ${isVideo ? '视频通话' : '语音通话'}`
    : phase === 'ringing' ? '正在呼叫对方…'
    : `${isVideo ? '视频通话' : '语音通话'} · ${fmtElapsed(elapsed)}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-label="通话">
      <div className="w-full max-w-lg rounded-2xl bg-bg p-5 text-center shadow-xl">
        {/* 对方头像 / 名称 */}
        <span
          className="mx-auto flex h-20 w-20 items-center justify-center rounded-full text-2xl text-white"
          style={{ background: avatarColor(peerName) }}
        >
          {initials(peerName)}
        </span>
        <h3 className="mt-3 text-lg font-semibold">{peerName}</h3>
        <p className="mt-1 text-sm text-text2">{statusText}</p>
        <p className="mt-1 text-xs text-text3">传输加密，端到端加密建设中</p>

        {error && <p className="mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
        {shareError && <p className="mt-3 rounded-lg bg-bg3 px-3 py-2 text-sm text-text2">{shareError}</p>}

        {/* 视频画面：远端大窗 + 本地小窗；语音通话只留音频元素 */}
        {isVideo && phase === 'ongoing' && (
          <div className="relative mt-4">
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video ref={remoteVideoRef} autoPlay playsInline className="h-64 w-full rounded-xl bg-black object-cover" />
            {!remoteReady && (
              <span className="absolute inset-0 flex items-center justify-center text-sm text-white/70">等待对方画面…</span>
            )}
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video ref={localVideoRef} autoPlay playsInline muted className="absolute bottom-2 right-2 h-24 w-32 rounded-lg bg-black object-cover" />
          </div>
        )}
        {isVideo && phase === 'ringing' && (
          <div className="mt-4">
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video ref={localVideoRef} autoPlay playsInline muted className="mx-auto h-36 w-56 rounded-xl bg-black object-cover" />
          </div>
        )}
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <audio ref={remoteAudioRef} autoPlay className="hidden" />

        {/* 操作区 */}
        {phase === 'ringing' && direction === 'incoming' && (
          <div className="mt-5 flex justify-center gap-4">
            <button onClick={decline} className="rounded-full bg-danger px-6 py-3 font-semibold text-white">拒接</button>
            <button onClick={accept} className="rounded-full bg-brand px-6 py-3 font-semibold text-on-brand">接听</button>
          </div>
        )}
        {phase === 'ringing' && direction === 'outgoing' && (
          <div className="mt-5 flex justify-center">
            <button onClick={hangup} className="rounded-full bg-danger px-6 py-3 font-semibold text-white">取消呼叫</button>
          </div>
        )}
        {phase === 'ongoing' && (
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button onClick={toggleMute} className={`rounded-full px-4 py-2.5 text-sm font-semibold ${muted ? 'bg-danger text-white' : 'bg-bg3'}`}>
              {muted ? '🔇 已静音' : '🎤 静音'}
            </button>
            {isVideo && (
              <button onClick={toggleCamera} className={`rounded-full px-4 py-2.5 text-sm font-semibold ${cameraOn ? 'bg-bg3' : 'bg-danger text-white'}`}>
                {cameraOn ? '📹 摄像头开' : '📹 摄像头关'}
              </button>
            )}
            {isVideo && (
              <button onClick={toggleShare} className={`rounded-full px-4 py-2.5 text-sm font-semibold ${sharing ? 'bg-brand text-on-brand' : 'bg-bg3'}`}>
                {sharing ? '🖥 停止共享' : '🖥 共享屏幕'}
              </button>
            )}
            <button onClick={hangup} className="rounded-full bg-danger px-6 py-2.5 font-semibold text-white">挂断</button>
          </div>
        )}
        {phase === 'ended' && (
          <div className="mt-5 flex justify-center">
            <button onClick={onClose} className="rounded-full bg-bg3 px-6 py-2.5 font-semibold">关闭</button>
          </div>
        )}
        <p className="mt-3 text-xs text-text3">
          {isVideo ? '视频默认 720p，弱网自动降画质；' : ''}媒体点对点直连，不经过服务器中转（无 TURN 中继时部分网络可能无法接通）。
        </p>
      </div>
    </div>
  );
}
