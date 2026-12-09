import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError, ensureOfficialPack, createPack, listPacks, serializePack } from '@/lib/stickers';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/stickers/packs — 贴纸包列表（官方首发包首次访问时幂等创建）。
export async function GET() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  try {
    ensureOfficialPack(u.id);
    const packs = listPacks(u.id);
    return json({ packs: packs.map((p) => serializePack(p, u.id)) });
  } catch (e) {
    return apiErr(e);
  }
}

// POST /api/stickers/packs { title, short_name } — 创建自有贴纸包（空包，需再加贴纸）。
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const p = createPack(u.id, { title: body.title, short_name: body.short_name });
    return json({ pack: serializePack(p, u.id) }, 201);
  } catch (e) {
    return apiErr(e);
  }
}
