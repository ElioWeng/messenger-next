'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, fetchMe, type Me, avatarColor, initials } from '@/lib/client';
import ThemeToggle from './ThemeToggle';
import { ENCRYPTION_DISCLAIMER } from '@/lib/e2ee';

/* 应用壳（U-01 / U-02，Phase 1B）：
   - 桌面：64px 窄图标栏（消息/联系人/频道/设置/我的）+ 可调宽列表（320–420px）+ 内容区。
   - 移动：顶部汉堡抽屉导航 + 列表/聊天两级页面；底部 Tab 只留“消息”。 */

// Route A 简化版：只保留消息 / 联系人 / 我的 / 设置。
// 频道、通话、Bot、举报的代码与数据仍在磁盘上，只是入口隐藏（可逆）。
const RAIL_NAV = [
  { key: 'chats', href: '/chats', icon: '💬', label: '消息' },
  { key: 'contacts', href: '/contacts', icon: '👥', label: '联系人' },
  { key: 'settings', href: '/settings', icon: '⚙️', label: '设置' },
  { key: 'profile', href: '/profile', icon: '🙂', label: '我的' },
];

const DRAWER_NAV = [...RAIL_NAV];

const SECTION_TITLE: Record<string, string> = {
  chats: '消息',
  contacts: '联系人',
  channels: '频道',
  profile: '我的',
  settings: '设置',
  reports: '举报审核',
};

export default function AppShell({
  active,
  list,
  children,
  mobileShow = 'list',
}: {
  active: string;
  list?: React.ReactNode;
  children: React.ReactNode;
  mobileShow?: 'list' | 'content';
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [listWidth, setListWidth] = useState(320);
  const resizing = useRef(false);

  useEffect(() => {
    fetchMe().then((m) => {
      if (!m) router.replace('/login');
      else setMe(m);
    });
    try {
      const w = Number(localStorage.getItem('mn-list-width') || 320);
      if (w >= 320 && w <= 420) setListWidth(w);
    } catch { /* ignore */ }
  }, [router]);

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!resizing.current) return;
      const w = Math.min(420, Math.max(320, e.clientX - 64));
      setListWidth(w);
    };
    const up = () => {
      if (resizing.current) {
        resizing.current = false;
        try { localStorage.setItem('mn-list-width', String(listWidth)); } catch { /* ignore */ }
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [listWidth]);

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    router.replace('/login');
  };

  return (
    <div className="flex h-full flex-col bg-bg text-text1 md:flex-row">
      {/* 桌面 64px 窄图标栏 */}
      <nav className="hidden w-16 shrink-0 flex-col items-center gap-1 border-r border-border bg-bg2 py-3 md:flex" aria-label="主导航">
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-brand text-xl font-bold text-on-brand" title="MESSENGER NEXT">
          M
        </div>
        {RAIL_NAV.map((n) => (
          <Link
            key={n.key}
            href={n.href}
            title={n.label}
            aria-label={n.label}
            className={`flex h-12 w-12 items-center justify-center rounded-xl text-xl ${
              active === n.key ? 'bg-bg3 text-brand-text' : 'text-text2 hover:bg-bg3'
            }`}
          >
            {n.icon}
          </Link>
        ))}
        <div className="mt-auto flex flex-col items-center gap-2">
          <ThemeToggle />
          {me && (
            <Link
              href="/profile"
              title={me.display_name}
              className="flex h-10 w-10 items-center justify-center rounded-full text-white"
              style={{ background: avatarColor(me.display_name) }}
            >
              {initials(me.display_name)}
            </Link>
          )}
          <button onClick={logout} title="退出登录" className="text-xs text-text3 hover:text-danger">
            退出
          </button>
        </div>
      </nav>

      {/* 移动顶栏：汉堡 + 当前分区 */}
      <header className="flex shrink-0 items-center gap-3 border-b border-border bg-bg px-3 py-2.5 md:hidden">
        <button
          onClick={() => setDrawerOpen(true)}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-bg3 text-lg"
          aria-label="打开导航抽屉"
        >
          ☰
        </button>
        <span className="flex-1 truncate font-semibold">{SECTION_TITLE[active] || 'MESSENGER NEXT'}</span>
        <ThemeToggle />
      </header>

      {/* 移动抽屉导航 */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setDrawerOpen(false)} />
          <aside className="absolute left-0 top-0 flex h-full w-72 flex-col bg-bg p-4 shadow-xl">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand text-xl font-bold text-on-brand">M</span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{me?.display_name || 'MESSENGER NEXT'}</div>
                <div className="truncate text-xs text-text3">{me ? `@${me.username} · ${me.public_id}` : ENCRYPTION_DISCLAIMER}</div>
              </div>
              <button onClick={() => setDrawerOpen(false)} className="rounded-full bg-bg3 px-2.5 py-1" aria-label="关闭导航">✕</button>
            </div>
            <nav className="mt-4 flex flex-col gap-1">
              {DRAWER_NAV.map((n) => (
                <Link
                  key={n.key}
                  href={n.href}
                  onClick={() => setDrawerOpen(false)}
                  className={`flex items-center gap-3 rounded-xl px-3 py-2.5 ${
                    active === n.key || pathname === n.href ? 'bg-bg3 font-semibold text-brand-text' : 'text-text1 hover:bg-bg2'
                  }`}
                >
                  <span className="text-xl">{n.icon}</span>
                  {n.label}
                </Link>
              ))}
            </nav>
            <button onClick={logout} className="mt-auto rounded-full bg-bg3 py-2.5 text-danger">退出登录</button>
          </aside>
        </div>
      )}

      {/* 列表栏（桌面可调宽；移动按两级显示/隐藏） */}
      {list && (
        <aside
          className={`relative w-full shrink-0 border-r border-border bg-bg md:w-auto ${
            mobileShow === 'content' ? 'hidden md:block' : 'block'
          }`}
          style={{ '--list-w': `${listWidth}px` } as React.CSSProperties}
        >
          <div className="flex h-full flex-col md:w-[var(--list-w)]">{list}</div>
          {/* 桌面拖动调宽手柄（320–420px） */}
          <div
            className="absolute right-0 top-0 hidden h-full w-1 cursor-col-resize hover:bg-brand/40 md:block"
            onMouseDown={() => { resizing.current = true; }}
            title="拖动调整列表宽度"
          />
        </aside>
      )}

      {/* 内容栏 */}
      <main
        className={`min-w-0 flex-1 flex-col bg-bg ${
          list ? (mobileShow === 'content' ? 'flex' : 'hidden md:flex') : 'flex'
        }`}
      >
        {children}
        <p className="border-t border-border px-4 py-1.5 text-center text-[11px] text-text3">
          {ENCRYPTION_DISCLAIMER} · 简化版 · 仅保留一对一文字聊天
        </p>
      </main>

      {/* 移动底部 Tab：只留“消息”主入口（U-02） */}
      <nav className="flex shrink-0 items-center justify-around border-t border-border bg-bg2 py-1.5 md:hidden" aria-label="底部导航">
        <Link
          href="/chats"
          className={`flex flex-col items-center gap-0.5 px-3 py-1 text-[11px] ${
            active === 'chats' ? 'font-semibold text-brand-text' : 'text-text2'
          }`}
        >
          <span className="text-xl leading-none">💬</span>
          消息
        </Link>
      </nav>
    </div>
  );
}
