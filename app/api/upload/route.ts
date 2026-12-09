import { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { getStorage, kindForMime, sniffMagic, MAX_FILE_BYTES } from '@/lib/storage';
import { isMember } from '@/lib/chat';
import { json, err, requireUser } from '@/lib/http';
import { uuidv7, nowIso } from '@/lib/ids';


// POST /api/upload — multipart { file, conversation_id }.
// Whitelist + magic-number check + size cap. No virus scan in Phase 1A
// (stated honestly in UI/docs); scan_status stays 'pending'.
// NOTE: no server-side virus scan — see SECURITY_PRIVACY_REPORT.md.
export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const form = await req.formData().catch(() => null);
  if (!form) return err('表单无效', 400);
  const file = form.get('file');
  const conversationId = String(form.get('conversation_id') ?? '');
  if (!(file instanceof File)) return err('缺少文件', 400, 'NO_FILE');
  if (!conversationId || !isMember(conversationId, u.id)) return err('不是该会话成员', 403, 'NOT_MEMBER');
  const kind = kindForMime(file.type);
  if (!kind) return err(`不支持的文件类型：${file.type || '未知'}`, 400, 'UNSUPPORTED_TYPE');
  const max = MAX_FILE_BYTES[kind];
  if (file.size > max) return err(`文件超过上限（${kind} ≤ ${Math.round(max / 1024 / 1024)} MB）`, 400, 'FILE_TOO_LARGE');
  if (file.size <= 0) return err('文件为空', 400);
  const buf = Buffer.from(await file.arrayBuffer());
  if (!sniffMagic(buf, file.type)) return err('文件内容与声明类型不符', 400, 'MAGIC_MISMATCH');
  const ext = (file.name.split('.').pop() || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) || 'bin';
  const key = `u/${u.id}/${new Date().toISOString().slice(0, 7)}/${uuidv7()}.${ext}`;
  const storage = getStorage();
  const saved = await storage.put(key, buf, file.type);
  const d = getDb();
  const now = nowIso();
  const id = uuidv7();
  d.prepare(
    `INSERT INTO attachments (id, uploader_id, conversation_id, storage_key, file_name, mime_type, file_size_bytes, kind, sha256, scan_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
  ).run(id, u.id, conversationId, key, file.name, file.type, saved.size, kind, saved.sha256, now, now);
  return json(
    {
      attachment: {
        id,
        file_name: file.name,
        mime_type: file.type,
        file_size_bytes: saved.size,
        kind,
        storage_key: key,
        url: `/api/files/${encodeURIComponent(key)}`,
        scan_status: 'pending',
      },
    },
    201,
  );
}
