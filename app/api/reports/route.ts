import { NextRequest } from 'next/server';
import { getDb, audit } from '@/lib/db';
import { scoreReport, recommendAction } from '@/lib/moderation';
import { json, err, requireUser } from '@/lib/http';
import { uuidv7, nowIso } from '@/lib/ids';


// GET /api/reports — review queue (all logged-in users can view in this local
// demo; a real admin role is Phase 2). Sorted pending first.
// POST /api/reports — file a report { target_type, target_id, reason, description? }.
export async function GET() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const d = getDb();
  const rows = d
    .prepare(
      `SELECT r.*, ru.username AS reporter_username, rp.display_name AS reporter_name
       FROM reports r JOIN users ru ON ru.id = r.reporter_id JOIN user_profiles rp ON rp.user_id = r.reporter_id
       ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END, r.created_at DESC LIMIT 100`,
    )
    .all();
  return json({ reports: rows });
}

export async function POST(req: NextRequest) {
  const u = await requireUser();
  if (u instanceof Response) return u;
  const body = await req.json().catch(() => null);
  if (!body) return err('请求体无效', 400);
  const targetType = body.target_type;
  const targetId = String(body.target_id ?? '');
  const reason = body.reason;
  // Phase 1B: allowlist 与 DB CHECK 一致（bot / sticker_pack 已在 reports.target_type 的 CHECK 中）。
  if (!['user', 'message', 'group', 'channel', 'bot', 'sticker_pack'].includes(targetType)) return err('target_type 无效', 400);
  if (!targetId) return err('缺少 target_id', 400);
  if (!['spam', 'harassment', 'violence', 'pornography', 'fraud', 'illegal', 'other'].includes(reason))
    return err('reason 无效', 400);
  const description = body.description ? String(body.description).slice(0, 1000) : null;
  const d = getDb();
  // Same user, same target, 24h: one live report only.
  const dup = d
    .prepare(
      `SELECT 1 FROM reports WHERE reporter_id = ? AND target_type = ? AND target_id = ? AND created_at > datetime('now', '-1 day')`,
    )
    .get(u.id, targetType, targetId);
  if (dup) return err('24 小时内已举报过该对象', 409, 'DUPLICATE_REPORT');
  // Snapshot the target content at report time (message body / user public id).
  let snapshot: Record<string, unknown> | null = null;
  if (targetType === 'message') {
    const m = d.prepare('SELECT id, sender_id, type, body, created_at FROM messages WHERE id = ?').get(targetId) as
      | Record<string, unknown>
      | undefined;
    if (m) snapshot = { message: m };
  } else if (targetType === 'user') {
    const usr = d.prepare('SELECT id, public_id, username FROM users WHERE id = ?').get(targetId) as
      | Record<string, unknown>
      | undefined;
    if (usr) snapshot = { user: usr };
  }
  const id = uuidv7();
  const now = nowIso();
  d.prepare(
    `INSERT INTO reports (id, reporter_id, target_type, target_id, target_snapshot, reason, description, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
  ).run(id, u.id, targetType, targetId, snapshot ? JSON.stringify(snapshot) : null, reason, description, now, now);
  audit('report_create', u.id, { target_type: targetType, reason }, 'report', id);
  // Advisory score shown to reviewers (never an automatic decision).
  const distinct = d
    .prepare('SELECT count(DISTINCT reporter_id) AS n FROM reports WHERE target_type = ? AND target_id = ?')
    .get(targetType, targetId) as { n: number };
  const { score, level } = scoreReport({
    reason,
    reporterCredibility: 0.5,
    targetPriorReports: 0,
    distinctReporters: distinct.n,
    targetAccountAgeDays: 30,
    targetPriorViolations: 0,
    descriptionLength: description?.length ?? 0,
  });
  return json(
    { ok: true, report_id: id, advisory: { score, level, recommended_action: recommendAction(score) } },
    201,
  );
}
