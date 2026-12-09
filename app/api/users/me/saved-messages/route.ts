import { json, requireUser } from '@/lib/http';
import { getOrCreateSavedMessages } from '@/lib/channels';

// GET /api/users/me/saved-messages — get-or-create my Saved Messages
// conversation (type='saved', kind='saved', only I am a member).
// This is the discovery endpoint for the forward target: the existing
// forward route accepts it because I am a member of it. Not part of the
// §4.4 route list — added because without it the Saved Messages
// conversation id is unreachable from any client.
export async function GET() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { conversation_id } = getOrCreateSavedMessages(u.id);
  return json({ conversation_id, type: 'saved', kind: 'saved', title: 'Saved Messages' });
}

export async function POST() {
  return GET();
}
