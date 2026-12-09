// Seed demo data (local only): 2 demo users + friendship + 1v1 history.
// Idempotent: runs once (skips when demo users already exist).
// Passwords come from .env.example defaults; change them after first run.
import { getDb } from '../src/lib/db';
import { createUser, getOrCreateDirect, findUserByEmail } from '../src/lib/users';
import { sendMessage } from '../src/lib/chat';
import { uuidv7, nowIso } from '../src/lib/ids';

export async function ensureSeed(): Promise<void> {
  // Route A: seeding is OFF by default — only run when SEED_DEMO=true
  // is set explicitly (e.g. a fresh local demo). Never auto-seed.
  if (process.env.SEED_DEMO !== 'true') return;
  const d = getDb();
  if (findUserByEmail(process.env.DEMO_USER_1_EMAIL || 'alice@demo.local')) return;

  const alice = createUser({
    email: process.env.DEMO_USER_1_EMAIL || 'alice@demo.local',
    username: 'alice_demo',
    password: process.env.DEMO_USER_1_PASSWORD || 'DemoPass123',
    displayName: 'Alice 演示',
    bio: 'MESSENGER NEXT 演示账号 1',
    publicId: 'MN10000001',
    verified: true,
  });
  const bob = createUser({
    email: process.env.DEMO_USER_2_EMAIL || 'bob@demo.local',
    username: 'bob_demo',
    password: process.env.DEMO_USER_2_PASSWORD || 'DemoPass123',
    displayName: 'Bob 演示',
    bio: 'MESSENGER NEXT 演示账号 2',
    publicId: 'MN10000002',
    verified: true,
  });
  const now = nowIso();
  const stmt = d.prepare(
    `INSERT INTO contacts (id, user_id, contact_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
  );
  stmt.run(uuidv7(), alice.id, bob.id, now, now);
  stmt.run(uuidv7(), bob.id, alice.id, now, now);

  const convId = getOrCreateDirect(alice.id, bob.id);
  const history: { sender: string; type: 'text'; body: string; minsAgo: number }[] = [
    { sender: alice.id, type: 'text', body: '你好！我是 Alice，这是 MESSENGER NEXT 的演示会话。', minsAgo: 65 },
    { sender: bob.id, type: 'text', body: '你好 Alice！收到，这条消息支持引用回复、编辑和撤回。', minsAgo: 60 },
    { sender: alice.id, type: 'text', body: '可以试试：长按消息选择回复 / 编辑（15 分钟内）/ 撤回（2 分钟内）。', minsAgo: 55 },
    { sender: bob.id, type: 'text', body: '图片、文件和语音消息也可以在这里发送，右上角可以切换深色主题。', minsAgo: 50 },
  ];
  for (const h of history) {
    // Backdate by inserting with explicit created_at via direct SQL (seed only).
    const { message } = sendMessage({
      conversationId: convId,
      senderId: h.sender,
      clientMessageId: uuidv7(),
      type: h.type,
      body: h.body,
    });
    const backdated = new Date(Date.now() - h.minsAgo * 60 * 1000).toISOString();
    d.prepare('UPDATE messages SET created_at = ?, updated_at = ? WHERE id = ?').run(backdated, backdated, message.id);
    d.prepare('UPDATE conversations SET last_message_at = ? WHERE id = ? AND last_message_id = ?').run(
      backdated,
      convId,
      message.id,
    );
  }
  // Mark Bob's messages as read by Alice for a realistic receipt state.
  d.prepare(
    `UPDATE message_receipts SET status = 'read', read_at = ? WHERE user_id = ? AND message_id IN (SELECT id FROM messages WHERE conversation_id = ? AND sender_id = ?)`,
  ).run(now, alice.id, convId, bob.id);
  console.log('[seed] demo users created: alice@demo.local / bob@demo.local (MN10000001 / MN10000002)');
}

// Allow `npx tsx scripts/seed.ts` manual runs.
if (require.main === module) {
  ensureSeed().then(() => process.exit(0));
}
