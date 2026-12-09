import fs from 'node:fs';
import path from 'node:path';

/* Playwright globalSetup：登录限流为 10 次/10 分钟（auth:login 桶），全套用例
   每测一登必然触发“请求过于频繁”。改为启动时 HTTP 登录一次，把会话写进
   storageState，各用例复用；全程只产生 1 次登录 POST（另有 1 个专用 UI 登录
   测试，共 2 次）。access token 15 分钟有效，整套用例约 7 分钟内跑完。
   globalSetup 在 webServer 启动后执行，http://localhost:3000 已就绪。 */

const BASE = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000';
const OUT = path.join(__dirname, '.auth', 'alice.json');

function parseSetCookie(header: string) {
  const parts = header.split(';').map((s) => s.trim());
  const [name, ...valueParts] = (parts[0] || '').split('=');
  const value = valueParts.join('=');
  const attrs: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const [k, ...v] = p.split('=');
    attrs[k.toLowerCase()] = v.join('=');
  }
  const maxAge = attrs['max-age'] ? Number(attrs['max-age']) : undefined;
  return {
    name,
    value,
    domain: 'localhost',
    path: attrs.path || '/',
    expires: maxAge ? Math.floor(Date.now() / 1000) + maxAge : -1,
    httpOnly: 'httponly' in attrs,
    secure: 'secure' in attrs,
    sameSite: (attrs.samesite ? attrs.samesite[0].toUpperCase() + attrs.samesite.slice(1).toLowerCase() : 'Lax') as 'Lax' | 'Strict' | 'None',
  };
}

export default async function globalSetup() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'alice@demo.local', password: 'DemoPass123' }),
  });
  if (!res.ok) {
    throw new Error(`globalSetup 登录失败: ${res.status} ${await res.text()}`);
  }
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const raw = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [];
  const cookies = raw.map(parseSetCookie).filter((c) => c.name && c.value);
  if (!cookies.some((c) => c.name === 'mn_access')) {
    throw new Error('globalSetup 未拿到 mn_access cookie');
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ cookies, origins: [] }, null, 2));
}
