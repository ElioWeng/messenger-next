import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { getOrCreateDirect, areFriends } from '@/lib/users';
import { json, err, requireUser } from '@/lib/http';
import { listUserConversations } from '@/lib/channels';


// GET /api/conversations — my conversation list (pinned first, last message desc),
// with per-conversation unread count computed live (no redundant counter).
// Phase 2：每行返回 is_archived: boolean（服务端 conversation_members.is_archived
// 列，Phase 1B 已持久化、此前未返回）；支持 ?archived=true|false 过滤
// （不传返回全部，保持旧行为；前端 ConversationList 按 is_archived 分主列表/已归档区）。
export async function GET(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const raw = req.nextUrl.searchParams.get('archived');
  const archived = raw === 'true' ? true : raw === 'false' ? false : undefined;
  const out = listUserConversations(u.id, { archived });
  return json({ conversations: out });
}

// POST /api/conversations { peer_id } — get-or-create a 1v1 conversation (friends only).
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  const peerId = String(body?.peer_id ?? '');
  if (!peerId || peerId === u.id) return err('peer_id 无效', 400);
  const d = getDb();
  if (!d.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(peerId))
    return err('对方用户不存在', 404, 'PEER_NOT_FOUND');
  if (!areFriends(u.id, peerId)) return err('须先成为好友才能发起私聊', 403, 'NOT_FRIENDS');
  const id = getOrCreateDirect(u.id, peerId);
  return json({ conversation_id: id }, 201);
}
