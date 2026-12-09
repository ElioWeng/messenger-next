// Local mock mail — Phase 1A NEVER sends real email.
// Verification / reset messages are appended to data/outbox/*.json and
// listed at /api/mock-mail (dev only) + shown on the auth pages.
// This replaces Resend/SMTP for the local MVP.
import fs from 'node:fs';
import path from 'node:path';
import { uuidv7, nowIso } from './ids';

export interface MockMail {
  id: string;
  to: string;
  subject: string;
  kind: 'email_verification' | 'password_reset' | 'login_alert';
  codeOrToken: string;
  body: string;
  created_at: string;
}

export function outboxDir(): string {
  return process.env.OUTBOX_DIR || path.join(process.cwd(), 'data', 'outbox');
}

export function sendMockMail(mail: Omit<MockMail, 'id' | 'created_at'>): MockMail {
  const dir = outboxDir();
  fs.mkdirSync(dir, { recursive: true });
  const full: MockMail = { ...mail, id: uuidv7(), created_at: nowIso() };
  fs.writeFileSync(path.join(dir, `${full.id}.json`), JSON.stringify(full, null, 2));
  return full;
}

export function listMockMail(limit = 50): MockMail[] {
  const dir = outboxDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')) as MockMail)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .slice(0, limit);
}
