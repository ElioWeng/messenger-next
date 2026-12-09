import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, getPack, installPack, uninstallPack, serializePack } from '@/lib/stickers';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// POST /api/stickers/packs/[id]/install — 安装贴纸包（幂等，重复安装返回 deduped）。
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await params;
  try {
    const r = installPack(u.id, id);
    const p = getPack(id);
    return json({ ...r, pack: p ? serializePack(p, u.id) : null });
  } catch (e) {
    return apiErr(e);
  }
}

// DELETE /api/stickers/packs/[id]/install — 卸载贴纸包。
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const { id } = await params;
  try {
    const r = uninstallPack(u.id, id);
    const p = getPack(id);
    return json({ ...r, pack: p ? serializePack(p, u.id) : null });
  } catch (e) {
    return apiErr(e);
  }
}
