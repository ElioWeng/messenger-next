// Phase 1B: chat folders (user-created, max 10 per user).
// Preset folders (全部/个人/群组/频道/未读) are virtual list filters owned
// by the UI; only user-created folders are stored here.
// Membership truth lives in folder_members; conversation_members.folder_id
// is a convenience pointer kept in sync (single-folder pointer, so it
// holds the most recently assigned folder when a conversation is in
// several folders).
import { getDb, audit } from './db';
import { uuidv7, nowIso } from './ids';
import { ApiError, MAX_FOLDERS_PER_USER } from './channels';

function fail(message: string, status = 400, code = 'BAD_REQUEST'): never {
  throw new ApiError(message, status, code);
}

export interface FolderRow {
  id: string;
  owner_id: string;
  name: string;
  icon: string | null;
  sort_order: number;
  is_system: number;
  created_at: string;
  updated_at: string;
}

export function getFolder(id: string): FolderRow | undefined {
  return getDb().prepare('SELECT * FROM chat_folders WHERE id = ?').get(id) as FolderRow | undefined;
}

export function listFolders(ownerId: string): (FolderRow & { conversation_ids: string[] })[] {
  const d = getDb();
  const folders = d
    .prepare(`SELECT * FROM chat_folders WHERE owner_id = ? ORDER BY sort_order ASC, created_at ASC`)
    .all(ownerId) as FolderRow[];
  return folders.map((f) => {
    const members = d
      .prepare(`SELECT conversation_id FROM folder_members WHERE folder_id = ? ORDER BY created_at ASC`)
      .all(f.id) as { conversation_id: string }[];
    return { ...f, conversation_ids: members.map((m) => m.conversation_id) };
  });
}

export function createFolder(ownerId: string, input: { name: string; icon?: string | null }): FolderRow {
  const name = String(input.name ?? '').trim();
  if (name.length < 1 || name.length > 32) fail('文件夹名称需为 1–32 个字符', 400, 'INVALID_NAME');
  const d = getDb();
  const count = (
    d.prepare('SELECT count(*) AS n FROM chat_folders WHERE owner_id = ?').get(ownerId) as { n: number }
  ).n;
  if (count >= MAX_FOLDERS_PER_USER) fail(`文件夹最多 ${MAX_FOLDERS_PER_USER} 个`, 409, 'FOLDER_LIMIT');
  const now = nowIso();
  const id = uuidv7();
  d.prepare(
    `INSERT INTO chat_folders (id, owner_id, name, icon, sort_order, is_system, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(id, ownerId, name, input.icon ? String(input.icon).slice(0, 32) : null, count, now, now);
  audit('folder_create', ownerId, { folder_id: id }, 'folder', id);
  return getFolder(id)!;
}

export function deleteFolder(ownerId: string, folderId: string): void {
  const f = getFolder(folderId);
  if (!f) fail('文件夹不存在', 404, 'NOT_FOUND');
  if (f.owner_id !== ownerId) fail('只能删除自己的文件夹', 403, 'FORBIDDEN');
  const d = getDb();
  const members = d
    .prepare('SELECT conversation_id FROM folder_members WHERE folder_id = ?')
    .all(folderId) as { conversation_id: string }[];
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM folder_members WHERE folder_id = ?').run(folderId);
    d.prepare('DELETE FROM chat_folders WHERE id = ?').run(folderId);
    // Clear the convenience pointer only where it still points here.
    const stmt = d.prepare(
      `UPDATE conversation_members SET folder_id = NULL WHERE conversation_id = ? AND user_id = ? AND folder_id = ?`,
    );
    for (const m of members) stmt.run(m.conversation_id, ownerId, folderId);
  });
  tx();
  audit('folder_delete', ownerId, { folder_id: folderId }, 'folder', folderId);
}

/** Replace a folder's members (PUT semantics). Every conversation must be
 *  one the user is a member of. Returns the new member list. */
export function setFolderMembers(ownerId: string, folderId: string, conversationIds: string[]): string[] {
  const f = getFolder(folderId);
  if (!f) fail('文件夹不存在', 404, 'NOT_FOUND');
  if (f.owner_id !== ownerId) fail('只能修改自己的文件夹', 403, 'FORBIDDEN');
  const ids = [...new Set(conversationIds.map((c) => String(c)).filter(Boolean))];
  const d = getDb();
  for (const cid of ids) {
    const m = d
      .prepare(
        `SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`,
      )
      .get(cid, ownerId);
    if (!m) fail(`会话 ${cid} 不存在或不是你的会话`, 400, 'CONVERSATION_NOT_FOUND');
  }
  const now = nowIso();
  const prev = d
    .prepare('SELECT conversation_id FROM folder_members WHERE folder_id = ?')
    .all(folderId) as { conversation_id: string }[];
  const tx = d.transaction(() => {
    d.prepare('DELETE FROM folder_members WHERE folder_id = ?').run(folderId);
    const ins = d.prepare(
      `INSERT INTO folder_members (id, folder_id, conversation_id, created_at) VALUES (?, ?, ?, ?)`,
    );
    for (const cid of ids) ins.run(uuidv7(), folderId, cid, now);
    // Sync the convenience pointer on the user's member rows.
    const clear = d.prepare(
      `UPDATE conversation_members SET folder_id = NULL WHERE conversation_id = ? AND user_id = ? AND folder_id = ?`,
    );
    for (const p of prev) clear.run(p.conversation_id, ownerId, folderId);
    const set = d.prepare(
      `UPDATE conversation_members SET folder_id = ? WHERE conversation_id = ? AND user_id = ?`,
    );
    for (const cid of ids) set.run(folderId, cid, ownerId);
  });
  tx();
  audit('folder_update_members', ownerId, { folder_id: folderId, count: ids.length }, 'folder', folderId);
  return ids;
}
