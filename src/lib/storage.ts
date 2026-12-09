// Storage abstraction — Phase 1A: local disk only.
// Interface is deliberately R2-shaped (key-based put/get/delete + signed URL)
// so a future Cloudflare R2 provider can replace LocalDiskStorage without
// touching callers. Phase 1A NEVER touches real cloud storage.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export interface StorageProvider {
  put(key: string, data: Buffer, mimeType: string): Promise<{ key: string; size: number; sha256: string }>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  /** Local stand-in for a 15-min signed URL: a same-origin /api/files/<key> path. */
  signedUrl(key: string, expiresSeconds?: number): string;
}

export function uploadsRoot(): string {
  return process.env.UPLOADS_DIR || path.join(process.cwd(), 'data', 'uploads');
}

export class LocalDiskStorage implements StorageProvider {
  constructor(private root: string = uploadsRoot()) {
    fs.mkdirSync(this.root, { recursive: true });
  }
  private abs(key: string): string {
    const p = path.join(this.root, key);
    if (!p.startsWith(this.root)) throw new Error('非法存储键');
    return p;
  }
  async put(key: string, data: Buffer): Promise<{ key: string; size: number; sha256: string }> {
    const p = this.abs(key);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
    return { key, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  }
  async get(key: string): Promise<Buffer | null> {
    const p = this.abs(key);
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p);
  }
  async delete(key: string): Promise<void> {
    const p = this.abs(key);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  signedUrl(key: string): string {
    return `/api/files/${encodeURIComponent(key)}`;
  }
}

/** Future provider (NOT implemented in Phase 1A — placeholder only):
 *  class R2Storage implements StorageProvider { ... S3-compatible, bucket 'messenger-next-media' }
 *  Swap via env STORAGE_PROVIDER=r2 in a later phase; no code path in Phase 1A
 *  constructs an R2 client or any cloud credential.
 */
export function getStorage(): StorageProvider {
  return new LocalDiskStorage();
}

export const ALLOWED_MIME: Record<string, string[]> = {
  image: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  video: ['video/mp4', 'video/webm'],
  audio: ['audio/mpeg', 'audio/ogg', 'audio/opus', 'audio/webm', 'audio/wav'],
  file: [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain',
    'application/zip',
  ],
};
export const MAX_FILE_BYTES: Record<string, number> = {
  image: 10 * 1024 * 1024,
  video: 100 * 1024 * 1024,
  audio: 25 * 1024 * 1024,
  file: 50 * 1024 * 1024,
};

export function kindForMime(mime: string): 'image' | 'video' | 'audio' | 'file' | null {
  for (const [kind, list] of Object.entries(ALLOWED_MIME)) {
    if (list.includes(mime)) return kind as 'image' | 'video' | 'audio' | 'file';
  }
  return null;
}

/** Magic-number sniffing (never trust the extension alone). Returns true when bytes match the claimed mime. */
export function sniffMagic(buf: Buffer, mime: string): boolean {
  const sig = (hex: string) => buf.subarray(0, hex.length / 2).toString('hex') === hex;
  switch (mime) {
    case 'image/jpeg': return sig('ffd8ff');
    case 'image/png': return sig('89504e470d0a1a0a');
    case 'image/webp': return buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP';
    case 'image/gif': return buf.subarray(0, 6).toString() === 'GIF87a' || buf.subarray(0, 6).toString() === 'GIF89a';
    case 'application/pdf': return buf.subarray(0, 5).toString() === '%PDF-';
    case 'application/zip': return sig('504b0304');
    default: return true; // formats without a stable magic header: extension+MIME whitelist is the check
  }
}
