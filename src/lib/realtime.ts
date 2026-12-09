// Local WebSocket hub — Phase 1A realtime (replaces Supabase Realtime).
// Single-process, in-memory: presence, typing relay, message fan-out.
// Invariant (Phase 0 §1.1): DB is the source of truth — first persist, then
// broadcast. This hub only forwards events for rows already committed.
// Runs inside the custom server (server.js) on the same port, path /ws.
import type { WebSocket } from 'ws';

export type HubEvent = {
  event: string;
  data: Record<string, unknown>;
  server_time: string;
};

interface Client {
  ws: WebSocket;
  userId: string;
  conversationIds: Set<string>;
}

const clients = new Map<WebSocket, Client>();
const presence = new Map<string, Set<WebSocket>>(); // userId -> sockets

export function hubRegister(ws: WebSocket, userId: string): void {
  clients.set(ws, { ws, userId, conversationIds: new Set() });
  if (!presence.has(userId)) presence.set(userId, new Set());
  presence.get(userId)!.add(ws);
  broadcastPresence(userId, true);
}

export function hubUnregister(ws: WebSocket): void {
  const c = clients.get(ws);
  if (!c) return;
  clients.delete(ws);
  const set = presence.get(c.userId);
  if (set) {
    set.delete(ws);
    if (set.size === 0) {
      presence.delete(c.userId);
      broadcastPresence(c.userId, false);
    }
  }
}

export function hubSubscribe(ws: WebSocket, conversationId: string): void {
  clients.get(ws)?.conversationIds.add(conversationId);
}

export function hubUnsubscribe(ws: WebSocket, conversationId: string): void {
  clients.get(ws)?.conversationIds.delete(conversationId);
}

/** Route A S1: drop subscriptions of users who are no longer members of a
 *  conversation (e.g. left after subscribing). Callers pass the current
 *  member user-ids; anyone subscribed but not in the set is unsubscribed. */
export function hubPruneConversation(conversationId: string, memberUserIds: Set<string>): void {
  for (const c of clients.values()) {
    if (c.conversationIds.has(conversationId) && !memberUserIds.has(c.userId)) {
      c.conversationIds.delete(conversationId);
    }
  }
}

export function hubSend(ws: WebSocket, event: string, data: Record<string, unknown>): void {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify({ event, data, server_time: new Date().toISOString() } satisfies HubEvent));
  }
}

export function hubBroadcastToConversation(conversationId: string, event: string, data: Record<string, unknown>): void {
  for (const c of clients.values()) {
    if (c.conversationIds.has(conversationId)) hubSend(c.ws, event, data);
  }
}

export function hubBroadcastToUser(userId: string, event: string, data: Record<string, unknown>): void {
  for (const c of clients.values()) {
    if (c.userId === userId) hubSend(c.ws, event, data);
  }
}

export function isOnline(userId: string): boolean {
  return presence.has(userId) && presence.get(userId)!.size > 0;
}

export function onlineUserIds(): string[] {
  return [...presence.keys()];
}

function broadcastPresence(userId: string, online: boolean): void {
  const payload = { user_id: userId, online, last_seen_at: new Date().toISOString() };
  for (const c of clients.values()) hubSend(c.ws, 'presence.update', payload);
}

export function hubStats(): { connections: number; onlineUsers: number } {
  return { connections: clients.size, onlineUsers: presence.size };
}
