// Shared client helpers: typed fetch + auth state.
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error((data as { error?: string }).error || `请求失败 (${res.status})`) as Error & {
      status?: number;
      code?: string;
    };
    e.status = res.status;
    e.code = (data as { code?: string }).code;
    throw e;
  }
  return data as T;
}

export interface Me {
  id: string;
  public_id: string;
  email: string;
  username: string;
  display_name: string;
  bio?: string | null;
  region?: string | null;
}

export async function fetchMe(): Promise<Me | null> {
  try {
    const data = await api<{ user: Me }>('/api/auth/me');
    return data.user;
  } catch {
    return null;
  }
}

export function timeLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now.getTime() - 86400000).toDateString() === d.toDateString();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  if (yesterday) return `昨天 ${hh}:${mm}`;
  // B-9: 跨年显示年份；当年内保持 M/D HH:mm。
  const year = d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}/`;
  return `${year}${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function avatarColor(name: string): string {
  const palette = ['#0e7c7b', '#7c5cbf', '#c2571b', '#2b6cb0', '#975a16', '#276749'];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 997;
  return palette[h % palette.length];
}

export function initials(name: string): string {
  return (name || '?').trim().slice(0, 1).toUpperCase();
}
