import { NextRequest } from 'next/server';
import { json, err, requireUser } from '@/lib/http';
import { ApiError } from '@/lib/channels';
import { listFolders, createFolder, deleteFolder, setFolderMembers } from '@/lib/folders';

function apiErr(e: unknown) {
  if (e instanceof ApiError) return err(e.message, e.status, e.code);
  throw e;
}

// GET /api/folders — my folders with member conversation ids.
export async function GET() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  return json({ folders: listFolders(u.id) });
}

// POST /api/folders { name, icon? } — create (max 10 per user).
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  try {
    const f = createFolder(u.id, { name: body.name, icon: body.icon ?? null });
    return json({ folder: { ...f, conversation_ids: [] } }, 201);
  } catch (e) {
    return apiErr(e);
  }
}

// PUT /api/folders { folder_id, conversation_ids } — replace folder members.
export async function PUT(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body || !body.folder_id || !Array.isArray(body.conversation_ids))
    return err('缺少 folder_id 或 conversation_ids', 400);
  try {
    const ids = setFolderMembers(u.id, String(body.folder_id), body.conversation_ids);
    return json({ folder_id: body.folder_id, conversation_ids: ids });
  } catch (e) {
    return apiErr(e);
  }
}

// DELETE /api/folders?id=... — delete a folder (members are just unlinked).
export async function DELETE(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const id = req.nextUrl.searchParams.get('id');
  if (!id) return err('缺少 id', 400);
  try {
    deleteFolder(u.id, id);
    return json({ ok: true });
  } catch (e) {
    return apiErr(e);
  }
}
