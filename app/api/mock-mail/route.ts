import { listMockMail } from '@/lib/mail';
import { json, err, currentUserAllowPending } from '@/lib/http';


// Mock outbox — NOT public in production. Requires a logged-in session
// (pending_verification counts: registration issues the session cookie
// before verification, so the register → verify flow still works) and
// only returns mail addressed to the caller's own email. Anonymous or
// cross-user reads return 401 / an empty filtered list.
export async function GET() {
  const u = await currentUserAllowPending();
  if (!u) return err('未登录', 401, 'UNAUTHORIZED');
  const mine = listMockMail(50).filter((m) => m.to.toLowerCase() === u.email.toLowerCase());
  return json({ mails: mine });
}
