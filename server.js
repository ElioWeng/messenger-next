// Custom server: Next.js + local WebSocket hub on the same port (path /ws).
// Local-only. No cloud realtime. Run with `npm run dev` / `npm start`.
const { createServer } = require('node:http');
const { parse } = require('node:url');
const next = require('next');
const { WebSocketServer } = require('ws');

const port = parseInt(process.env.PORT || '3000', 10);
const dev = process.env.NODE_ENV !== 'production';
// K2 修复：必须把实际端口传给 Next。proxy.ts 用 req.nextUrl.origin 作本站
// origin 做 CSRF 校验；next({ dev }) 不传 port 时 Next 默认 origin 为
// localhost:3000，部署到 3100（或 Railway 动态 $PORT）时浏览器 Origin 与之
// 不一致，全部写操作被 403 CSRF_BLOCKED。传 port 后 nextUrl.origin 跟随
// 实际监听端口。
const app = next({ dev, port });
const handle = app.getRequestHandler();

app.prepare().then(async () => {
  // Register TS path aliases for the hub: use tsx-compiled import via dynamic import.
  // server.js runs plain Node; the hub is TS, so load it through tsx if present.
  let hub;
  try {
    // Register the tsx CJS loader so .ts lib files can be required/imported.
    require('tsx/cjs');
    hub = await import('./src/lib/realtime.ts');
  } catch (e) {
    console.error('[ws] failed to load realtime hub (tsx):', e.message);
    process.exit(1);
  }
  const { getDb } = await import('./src/lib/db.ts');
  const { verifyAccessToken } = await import('./src/lib/auth.ts');
  const { isMember, conversationMembers } = await import('./src/lib/chat.ts');
  const { isFriendRequestExpired } = await import('./src/lib/rules.ts');
  // Phase 2 (calls): signalling validation + call lifecycle service.
  // Loaded here (not per-message) so the WS relay stays synchronous.
  const signaling = await import('./src/lib/signaling.ts');
  const callsLib = await import('./src/lib/calls.ts');

  // Ensure DB schema exists + seed demo data on first boot.
  // Route A: seeding is OFF by default — only run when SEED_DEMO=true
  // is set explicitly. Existing demo accounts in the DB are untouched.
  getDb();
  if (process.env.SEED_DEMO === 'true') {
    try {
      const seed = await import('./scripts/seed.ts');
      if (typeof seed.ensureSeed === 'function') await seed.ensureSeed();
    } catch (e) {
      console.error('[seed] skipped:', e.message);
    }
  }

  // Ensure the calls table exists (idempotent; same DDL as
  // db/migrations/005_calls_sqlite.sql; see src/lib/calls.ts).
  try { callsLib.ensureCallsTable(); } catch { /* ignore */ }

  const server = createServer((req, res) => {
    const parsed = parse(req.url, true);
    handle(req, res, parsed);
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const { pathname, query } = parse(req.url || '', true);
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }
    // Auth: httpOnly cookie (browser sends it on the upgrade request) or ?token= fallback.
    let token = String(query.token || '');
    if (!token) {
      const cookieHeader = req.headers.cookie || '';
      const m = cookieHeader.match(/(?:^|;\s*)mn_access=([^;]+)/);
      if (m) token = decodeURIComponent(m[1]);
    }
    const user = verifyAccessToken(token);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, user);
    });
  });

  wss.on('connection', (ws, _req, user) => {
    hub.hubRegister(ws, user.id);
    // Auto-subscribe to all conversations the user is a member of.
    try {
      const d = getDb();
      const rows = d
        .prepare('SELECT conversation_id FROM conversation_members WHERE user_id = ? AND left_at IS NULL')
        .all(user.id);
      for (const r of rows) hub.hubSubscribe(ws, r.conversation_id);
    } catch { /* ignore */ }
    hub.hubSend(ws, 'presence.update', { user_id: user.id, online: true });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.event === 'ping') { hub.hubSend(ws, 'pong', {}); return; }
      if (msg.event === 'typing.start' || msg.event === 'typing.stop') {
        const convId = msg.data?.conversation_id;
        if (typeof convId === 'string') {
          // Route A S1: only members may broadcast typing into a conversation.
          if (!isMember(convId, user.id)) {
            hub.hubSend(ws, 'error', { code: 'NOT_MEMBER', message: '不是该会话成员' });
          } else {
            hub.hubBroadcastToConversation(convId, msg.event, {
              conversation_id: convId, user_id: user.id, display_name: user.display_name,
            });
          }
        }
        return;
      }
      if (msg.event === 'subscribe') {
        // Route A S1: only members may subscribe to a conversation.
        if (typeof msg.data?.conversation_id === 'string') {
          const convId = msg.data.conversation_id;
          if (!isMember(convId, user.id)) {
            hub.hubSend(ws, 'error', { code: 'NOT_MEMBER', message: '不是该会话成员' });
          } else {
            hub.hubSubscribe(ws, convId);
          }
        }
        return;
      }
      // Phase 2 (calls): ephemeral SDP/ICE relay. Lifecycle events
      // (call.ring/accept/decline/end/busy) are NOT relayed here — they
      // are persisted via REST first and fanned out by the 500ms poller
      // below. This branch only relays call.offer / call.answer /
      // call.ice, after validateSignal() checks: caller is a participant
      // of an existing live call, member of its conversation, and the
      // payload envelope is well-formed. SDP/ICE are never stored.
      // Busy guard: an offer to a user already in another live call is
      // answered with 'call.busy' to the sender instead of relaying.
      if (msg.event === 'call.offer' || msg.event === 'call.answer' || msg.event === 'call.ice') {
        try {
          const v = signaling.validateSignal(user.id, msg.event, msg.data || {});
          if (msg.event === 'call.offer' && callsLib.findLiveCallForUser(v.peerId, v.call.id)) {
            hub.hubSend(ws, 'call.busy', {
              call_id: v.call.id, conversation_id: v.call.conversation_id, user_id: v.peerId,
            });
            return;
          }
          hub.hubBroadcastToUser(v.peerId, msg.event, {
            ...(msg.data || {}), sender_id: user.id, call_id: v.call.id,
          });
        } catch (e) {
          hub.hubSend(ws, 'error', { code: e.code || 'CALL_SIGNAL_DENIED', message: e.message || '信令被拒绝' });
        }
        return;
      }
      // Phase 2 (calls): lifecycle events sent over WS are rejected, not
      // silently dropped — they must go through REST (persist first).
      if (
        msg.event === 'call.ring' || msg.event === 'call.accept' ||
        msg.event === 'call.decline' || msg.event === 'call.end' || msg.event === 'call.busy'
      ) {
        hub.hubSend(ws, 'error', { code: 'USE_REST', message: `${msg.event} 须走 REST 持久化，不可直接经 WS 发送` });
        return;
      }
      // Message sending over WS is intentionally NOT the primary path:
      // clients POST /api/conversations/:id/messages (persist first),
      // then the route handler broadcasts. WS send is rejected to keep
      // "first persist, then broadcast" in exactly one place.
      if (msg.event === 'message.send') {
        hub.hubSend(ws, 'error', { code: 'USE_REST', message: '请用 POST /api/conversations/:id/messages 发送消息' });
      }
    });
    ws.on('close', () => hub.hubUnregister(ws));
    ws.on('error', () => hub.hubUnregister(ws));
    // 30s heartbeat (Phase 0 §1.6.1)
    const iv = setInterval(() => {
      if (ws.readyState === 1) ws.ping();
      else clearInterval(iv);
    }, 30000);
    ws.on('close', () => clearInterval(iv));
  });

  // Message fan-out: the WS server polls committed rows and pushes them.
  // (Route handlers run in Next's bundled module graph, a different module
  // instance from this file, so they cannot share the in-memory hub.
  // Polling the DB keeps "first persist, then broadcast" in exactly one
  // place and works across instances. Interval 500ms, local only.)
  // Phase 1B: the same poller also fans out 'channel.post' (new messages in
  // kind='channel' conversations, alongside the unchanged 'message.new'),
  // 'channel.subscriber' (new channel_subscriptions rows) and
  // 'folder.update' (folder_members changes). Each section is independent:
  // a failure in one never blocks the others or 'message.new'.
  let lastPoll = new Date(Date.now() - 60 * 1000).toISOString();
  const seenMsg = new Map(); // message id -> updated_at last pushed
  // New-event watermarks start at boot time (not -60s): a restart must not
  // replay old subscribes / folder edits as new events.
  let lastSubPoll = new Date().toISOString();
  let lastFolderPoll = new Date().toISOString();
  // Phase 2 (calls): lifecycle watermark starts at boot (no replay).
  let lastCallPoll = new Date().toISOString();
  setInterval(() => {
    try {
      const d = getDb();
      const rows = d.prepare(
        `SELECT m.*, p.display_name AS sender_name, c.kind AS conv_kind FROM messages m
         JOIN user_profiles p ON p.user_id = m.sender_id
         JOIN conversations c ON c.id = m.conversation_id
         WHERE m.created_at > ? OR m.updated_at > ? ORDER BY m.created_at ASC LIMIT 200`,
      ).all(lastPoll, lastPoll);
      const now = new Date().toISOString();
      lastPoll = now;
      // Route A S1: prune subscribers who are no longer members (left_at
      // set after they subscribed) before fanning out this batch.
      for (const convId of new Set(rows.map((r) => r.conversation_id))) {
        try {
          hub.hubPruneConversation(convId, new Set(conversationMembers(convId).map((x) => x.user_id)));
        } catch { /* ignore */ }
      }
      for (const m of rows) {
        const prev = seenMsg.get(m.id);
        seenMsg.set(m.id, m.updated_at);
        if (!prev) {
          hub.hubBroadcastToConversation(m.conversation_id, 'message.new', {
            message: { ...m, sender_name: m.sender_name },
          });
          // Phase 1B: channel posts additionally fan out as 'channel.post'
          // (same payload; 'message.new' behaviour is unchanged).
          if (m.conv_kind === 'channel') {
            hub.hubBroadcastToConversation(m.conversation_id, 'channel.post', {
              message: { ...m, sender_name: m.sender_name },
            });
          }
        } else if (prev !== m.updated_at) {
          if (m.is_recalled) {
            hub.hubBroadcastToConversation(m.conversation_id, 'message.recall', {
              message_id: m.id, conversation_id: m.conversation_id, recalled_by: m.recalled_by,
            });
          } else if (m.is_edited) {
            hub.hubBroadcastToConversation(m.conversation_id, 'message.edit', {
              message: { ...m, sender_name: m.sender_name },
            });
          }
        }
      }
      if (seenMsg.size > 5000) {
        // prune old entries
        const ids = [...seenMsg.keys()].slice(0, 1000);
        for (const id of ids) seenMsg.delete(id);
      }
    } catch { /* ignore */ }

    // Phase 1B: new channel subscriptions -> 'channel.subscriber'.
    // Only subscribes are visible: unsubscribes DELETE the row and leave no
    // tombstone, so no 'subscribed: false' event can be polled (documented
    // limitation; clients should refetch subscriber counts on demand).
    try {
      const d = getDb();
      const subs = d.prepare(
        `SELECT s.channel_id, s.user_id, ch.conversation_id, ch.subscriber_count
         FROM channel_subscriptions s JOIN channels ch ON ch.id = s.channel_id
         WHERE s.subscribed_at > ? ORDER BY s.subscribed_at ASC LIMIT 100`,
      ).all(lastSubPoll);
      lastSubPoll = new Date().toISOString();
      for (const s of subs) {
        hub.hubBroadcastToConversation(s.conversation_id, 'channel.subscriber', {
          channel_id: s.channel_id,
          user_id: s.user_id,
          subscribed: true,
          subscriber_count: s.subscriber_count,
        });
      }
    } catch { /* ignore */ }

    // Phase 1B: folder membership changes -> 'folder.update' (to the owner).
    // setFolderMembers() re-inserts ALL members with a fresh created_at, so
    // one event per changed folder (deduped by DISTINCT folder_id). Folder
    // creation/deletion have no folder_members rows and are not covered.
    try {
      const d = getDb();
      const changed = d.prepare(
        `SELECT DISTINCT folder_id FROM folder_members WHERE created_at > ? LIMIT 100`,
      ).all(lastFolderPoll);
      lastFolderPoll = new Date().toISOString();
      for (const r of changed) {
        const f = d.prepare('SELECT owner_id FROM chat_folders WHERE id = ?').get(r.folder_id);
        if (!f) continue;
        const members = d.prepare(
          'SELECT conversation_id FROM folder_members WHERE folder_id = ? ORDER BY created_at ASC',
        ).all(r.folder_id);
        hub.hubBroadcastToUser(f.owner_id, 'folder.update', {
          folder_id: r.folder_id,
          owner_id: f.owner_id,
          conversation_ids: members.map((x) => x.conversation_id),
        });
      }
    } catch { /* ignore */ }
  }, 500);

  // Phase 2 (calls): lifecycle fan-out + ring-timeout sweeper, appended
  // as separate timers so the 500ms message poller above is untouched.
  // Lifecycle fan-out polls calls.updated_at (same persist-first pattern
  // as message.new): ringing->call.ring, ongoing->call.accept,
  // declined->call.decline, ended->call.end, missed->call.missed.
  // The sweeper marks ringing calls older than 30s as missed every 10s;
  // the next fan-out pass broadcasts the resulting call.missed.
  setInterval(() => {
    try {
      const d = getDb();
      const changed = d.prepare(
        `SELECT * FROM calls WHERE updated_at > ? ORDER BY updated_at ASC LIMIT 100`,
      ).all(lastCallPoll);
      lastCallPoll = new Date().toISOString();
      for (const c of changed) {
        const ev =
          c.status === 'ringing' ? 'call.ring'
          : c.status === 'ongoing' ? 'call.accept'
          : c.status === 'declined' ? 'call.decline'
          : c.status === 'ended' ? 'call.end'
          : c.status === 'missed' ? 'call.missed'
          : null;
        if (!ev) continue;
        hub.hubBroadcastToConversation(c.conversation_id, ev, signaling.callLifecyclePayload(c));
      }
    } catch { /* ignore — calls table missing until first use */ }
  }, 500);

  setInterval(() => {
    try { callsLib.markMissedCalls(); } catch { /* ignore */ }
  }, 10 * 1000);

  // Periodic sweeper: mark expired friend requests (30-day rule) every hour.
  setInterval(() => {
    try {
      const d = getDb();
      const pending = d.prepare("SELECT id, created_at FROM friend_requests WHERE status = 'pending'").all();
      const now = Date.now();
      const stmt = d.prepare("UPDATE friend_requests SET status = 'expired', updated_at = ? WHERE id = ?");
      for (const r of pending) {
        if (isFriendRequestExpired(new Date(r.created_at).getTime(), now)) stmt.run(new Date().toISOString(), r.id);
      }
    } catch { /* ignore */ }
  }, 60 * 60 * 1000);

  server.listen(port, () => {
    console.log(`[messenger-next] ready on http://localhost:${port} (ws: /ws)`);
  });
});
