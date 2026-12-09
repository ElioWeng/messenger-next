// Phase 2 call signalling: validation + ICE configuration.
// Signalling and media are separate (Phase 0 WEBRTC_ANALYSIS.md §2.3):
// the WS hub only relays SDP/ICE text; it never sees media, and SDP/ICE
// are never persisted. Lifecycle (ring/accept/decline/end/missed) is
// persisted in `calls` via REST first, then fanned out by the server.js
// 500ms poller — the same persist-first pattern as message.new.
//
// STUN / TURN (honest limits — see CALLS_REPORT.md):
// - STUN: stun:stun.l.google.com:19302 — public Google STUN endpoint,
//   no account, no key, no signup. It only reveals a public IP:port;
//   it relays no media.
// - TURN: NONE configured locally. No LiveKit / Cloudflare Realtime /
//   Twilio / coturn is connected, no account was created, nothing was
//   paid. Consequence: calls between two hosts behind symmetric NATs or
//   restrictive firewalls may fail to connect. Cross-NAT connectivity is
//   UNVERIFIED and must never be reported as verified.
// - Media transport is DTLS-SRTP (transport encryption). This is NOT
//   end-to-end encryption; the UI keeps "传输加密，端到端加密建设中".

import { getCall, isParticipant, otherParty, type CallRow } from './calls';
import { isMember } from './chat';
import { ApiError } from './channels';

// ICE / RTC 配置已抽到客户端安全纯常量模块 ./rtc-config（B0 修复）：
// CallOverlay 只 import 它，不再经本文件触及 better-sqlite3。
// 此处 re-export 保持服务端与测试的既有 import 路径不变
//（server.js、tests/calls.test.ts 用 signaling.ICE_SERVERS / RTC_CONFIG）。
export { ICE_SERVERS, RTC_CONFIG } from './rtc-config';

export const CALL_SIGNAL_EVENTS = [
  'call.offer',
  'call.answer',
  'call.ice',
  'call.ring',
  'call.accept',
  'call.decline',
  'call.end',
  'call.busy',
] as const;

export type CallSignalEvent = (typeof CALL_SIGNAL_EVENTS)[number];

export function isCallSignalEvent(event: string): event is CallSignalEvent {
  return (CALL_SIGNAL_EVENTS as readonly string[]).includes(event);
}

/** SDP/ICE relay is only for the two participants, only while the call is
 *  live (ringing/ongoing), and only for the call's own conversation.
 *  Returns the call row + the peer to relay to. Throws ApiError (403/404/
 *  409) on any violation; the WS hub turns it into an 'error' event. */
export function validateSignal(
  senderId: string,
  event: string,
  data: Record<string, unknown>,
): { call: CallRow; peerId: string } {
  if (!isCallSignalEvent(event)) {
    throw new ApiError(`未知通话信令事件 ${event}`, 400, 'BAD_REQUEST');
  }
  // Lifecycle events (ring/accept/decline/end/busy) are NOT relayed over
  // WS: they are persisted via REST and fanned out by the poller. A WS
  // client sending them gets a clear rejection instead of silent fan-out.
  if (event === 'call.ring' || event === 'call.accept' || event === 'call.decline' || event === 'call.end' || event === 'call.busy') {
    throw new ApiError(`${event} 须走 REST 持久化，不可直接经 WS 发送`, 400, 'USE_REST');
  }
  const callId = String(data.call_id ?? '');
  if (!callId) throw new ApiError('缺少 call_id', 400, 'BAD_REQUEST');
  const call = getCall(callId);
  if (!call) throw new ApiError('通话不存在', 404, 'NOT_FOUND');
  if (!isParticipant(call, senderId)) throw new ApiError('不是该通话的参与方', 403, 'NOT_PARTICIPANT');
  const conversationId = String(data.conversation_id ?? '');
  if (conversationId && conversationId !== call.conversation_id) {
    throw new ApiError('conversation_id 与通话不符', 403, 'CONVERSATION_MISMATCH');
  }
  if (!isMember(call.conversation_id, senderId)) throw new ApiError('不是该会话成员', 403, 'NOT_MEMBER');
  if (call.status !== 'ringing' && call.status !== 'ongoing') {
    throw new ApiError(`通话已结束（${call.status}），不可再交换信令`, 409, 'INVALID_STATE');
  }
  // SDP payload sanity: offer/answer must carry an RTCSessionDescription-
  // shaped object; ICE must carry a candidate (null = end-of-candidates,
  // allowed). The hub never inspects media, only this envelope.
  if (event === 'call.offer' || event === 'call.answer') {
    const sdp = data.sdp as Record<string, unknown> | undefined;
    if (!sdp || typeof sdp.type !== 'string' || typeof sdp.sdp !== 'string') {
      throw new ApiError('offer/answer 缺少合法 SDP', 400, 'BAD_SDP');
    }
  }
  if (event === 'call.ice') {
    const cand = data.candidate as Record<string, unknown> | null | undefined;
    if (cand !== null && cand !== undefined && typeof cand.candidate !== 'string') {
      throw new ApiError('ICE candidate 格式非法', 400, 'BAD_ICE');
    }
  }
  const peerId = otherParty(call, senderId);
  if (!peerId) throw new ApiError('无法确定对端', 403, 'NOT_PARTICIPANT');
  return { call, peerId };
}

/** Payload the poller broadcasts for a lifecycle change. */
export function callLifecyclePayload(call: CallRow): Record<string, unknown> {
  return {
    call_id: call.id,
    conversation_id: call.conversation_id,
    caller_id: call.caller_id,
    callee_id: call.callee_id,
    type: call.type,
    status: call.status,
    started_at: call.started_at,
    ended_at: call.ended_at,
    duration_seconds: call.duration_seconds,
  };
}

/** Signalling flow (one call, happy path) — implemented by CallOverlay +
 *  server.js; documented here so the report and the code agree:
 *  1. A POST /api/calls {conversation_id, callee_id, type} -> ringing row.
 *  2. Poller -> 'call.ring' to the conversation (B sees incoming UI).
 *  3. B POST /api/calls/:id/accept -> ongoing; poller -> 'call.accept'.
 *  4. A (caller) creates RTCPeerConnection, getUserMedia, createOffer;
 *     WS 'call.offer' (SDP) -> relayed to B (validated, never stored).
 *  5. B setRemoteDescription, createAnswer; WS 'call.answer' -> A.
 *  6. Both sides WS 'call.ice' (candidates) until ICE connects; media
 *     flows P2P (DTLS-SRTP). No server ever sees media.
 *  7. Either side POST /api/calls/:id/end -> ended (+duration);
 *     poller -> 'call.end'. No-answer in 30s -> sweeper marks missed;
 *     poller -> 'call.missed'. B declines -> 'call.decline'. */
export const SIGNAL_FLOW_DOC = 'offer/answer/ICE via WS relay; lifecycle via REST + poller';
