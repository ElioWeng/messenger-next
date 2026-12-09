import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { serializeMessage, type MessageRow } from '@/lib/chat';
import { json, requireUser } from '@/lib/http';


// GET /api/messages/search?q=...&conversation_id=... — substring search over
// my own conversations only (Phase 1A: LIKE; PG trigram deferred to Phase 2).
export async function GET(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const q = (req.nextUrl.searchParams.get('q') || '').trim();
  const convId = req.nextUrl.searchParams.get('conversation_id');
  if (!q) return json({ messages: [] });
  const d = getDb();
  const like = `%${q}%`;
  const rows = (
    convId
      ? d.prepare(
          `SELECT m.* FROM messages m JOIN conversation_members cm
           ON cm.conversation_id = m.conversation_id AND cm.user_id = ? AND cm.left_at IS NULL
           WHERE m.conversation_id = ? AND m.body LIKE ? AND m.is_recalled = 0
           ORDER BY m.created_at DESC LIMIT 50`,
        ).all(u.id, convId, like)
      : d.prepare(
          `SELECT m.* FROM messages m JOIN conversation_members cm
           ON cm.conversation_id = m.conversation_id AND cm.user_id = ? AND cm.left_at IS NULL
           WHERE m.body LIKE ? AND m.is_recalled = 0
           ORDER BY m.created_at DESC LIMIT 50`,
        ).all(u.id, like)
  ) as MessageRow[];
  return json({ messages: rows.map((m) => serializeMessage(m, u.id)) });
}
