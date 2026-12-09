import { NextRequest } from 'next/server';
import { json, err, requireUser, publicUser } from '@/lib/http';
import { findPublicUserByUsername } from '@/lib/channels';

// GET /api/users/by-username/[name] — public profile by @username.
// Public fields only; non-searchable users are indistinguishable from missing.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ name: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { name } = await ctx.params;
  const row = findPublicUserByUsername(name);
  if (!row || !row.is_searchable) return err('用户不存在', 404, 'NOT_FOUND');
  return json({ user: publicUser(row) });
}
