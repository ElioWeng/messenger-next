import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getStorage } from '@/lib/storage';
import { requireUser, err } from '@/lib/http';


// GET /api/files/<storage_key...> — serve a local upload to a conversation
// member (or the uploader). Private by default; no guessable public URL.
export async function GET(_req: NextRequest, ctx: { params: Promise<{ key: string[] }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { key } = await ctx.params;
  const storageKey = key.map(decodeURIComponent).join('/');
  const d = getDb();
  const att = d.prepare('SELECT * FROM attachments WHERE storage_key = ?').get(storageKey) as
    | Record<string, unknown>
    | undefined;
  if (!att) return err('文件不存在', 404, 'NOT_FOUND');
  const allowed =
    String(att.uploader_id) === u.id ||
    !!d
      .prepare(
        `SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`,
      )
      .get(String(att.conversation_id), u.id);
  if (!allowed) return err('无权访问该文件', 403, 'FORBIDDEN');
  const data = await getStorage().get(storageKey);
  if (!data) return err('文件不存在', 404, 'NOT_FOUND');
  return new NextResponse(new Uint8Array(data), {
    headers: {
      'Content-Type': String(att.mime_type),
      'Content-Disposition': `inline; filename="${encodeURIComponent(String(att.file_name))}"`,
      'Cache-Control': 'private, max-age=900',
    },
  });
}
