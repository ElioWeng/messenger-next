'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import ThemeToggle from '@/components/ThemeToggle';
import { api, fetchMe, type Me } from '@/lib/client';
import { ENCRYPTION_DISCLAIMER } from '@/lib/e2ee';

/* 设置页（U-17）：按账号 / 聊天设置 / 通知 / 隐私 / 外观 / 数据与存储分组。
   通知开关与聊天字号为本机偏好（localStorage），不上传服务器。
   加密文案保持“传输加密，端到端加密建设中”，不声称 E2EE。 */

interface Session {
  id: string;
  last_active_at: string;
  created_at: string;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-4 rounded-2xl border border-border p-4">
      <h2 className="font-semibold">{title}</h2>
      <div className="mt-2 text-sm text-text2">{children}</div>
    </section>
  );
}

export default function SettingsPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [fontSize, setFontSize] = useState('15px');
  const [notifyMsg, setNotifyMsg] = useState(true);
  const [notifySound, setNotifySound] = useState(true);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    fetchMe().then(setMe);
    api<{ sessions: Session[] }>('/api/auth/me').then((d) => setSessions(d.sessions || [])).catch(() => {});
    try {
      const fs = localStorage.getItem('mn-chat-font-size');
      if (fs) setFontSize(fs);
      setNotifyMsg(localStorage.getItem('mn-notify-msg') !== 'off');
      setNotifySound(localStorage.getItem('mn-notify-sound') !== 'off');
    } catch { /* ignore */ }
  }, []);

  const setFont = (v: string) => {
    setFontSize(v);
    try { localStorage.setItem('mn-chat-font-size', v); } catch { /* ignore */ }
    setMsg('聊天字号已保存（下次打开会话生效）');
  };

  const toggleNotify = (kind: 'msg' | 'sound', v: boolean) => {
    if (kind === 'msg') {
      setNotifyMsg(v);
      try { localStorage.setItem('mn-notify-msg', v ? 'on' : 'off'); } catch { /* ignore */ }
    } else {
      setNotifySound(v);
      try { localStorage.setItem('mn-notify-sound', v ? 'on' : 'off'); } catch { /* ignore */ }
    }
  };

  const logoutAll = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    window.location.href = '/login';
  };

  return (
    <AppShell active="settings">
      <div className="mx-auto w-full max-w-xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">设置</h1>

        <Section title="账号">
          {me ? (
            <div>
              <p>{me.display_name}（{me.public_id}）</p>
              <p className="mt-1">@{me.username} · {me.email}</p>
              <Link href="/profile" className="mt-2 inline-block rounded-full bg-brand px-4 py-2 font-semibold text-on-brand">编辑个人资料 →</Link>
            </div>
          ) : (
            <p>加载中…</p>
          )}
        </Section>

        <Section title="聊天设置">
          <div className="flex items-center justify-between gap-3">
            <span>聊天字号</span>
            <span className="flex gap-1.5">
              {([['14px', '小'], ['15px', '标准'], ['17px', '大']] as [string, string][]).map(([v, label]) => (
                <button
                  key={v}
                  onClick={() => setFont(v)}
                  className={`rounded-full px-3 py-1 ${fontSize === v ? 'bg-brand font-semibold text-on-brand' : 'bg-bg3 text-text1'}`}
                >
                  {label}
                </button>
              ))}
            </span>
          </div>
          <p className="mt-2">发送方式：Enter 发送，Shift+Enter 换行。气泡样式：圆角 14px，自己消息尾部收敛。</p>
          <p className="mt-1">长消息超过 600 字自动折叠，可点“展开全文”。</p>
          {msg && <p className="mt-2 text-success">{msg}</p>}
        </Section>

        <Section title="通知">
          <label className="flex items-center justify-between gap-3 py-1">
            <span>新消息通知（本机偏好）</span>
            <input type="checkbox" checked={notifyMsg} onChange={(e) => toggleNotify('msg', e.target.checked)} className="h-4 w-4 accent-[#2f7cf6]" />
          </label>
          <label className="flex items-center justify-between gap-3 py-1">
            <span>消息提示音（本机偏好）</span>
            <input type="checkbox" checked={notifySound} onChange={(e) => toggleNotify('sound', e.target.checked)} className="h-4 w-4 accent-[#2f7cf6]" />
          </label>
          <p className="mt-1 text-text3">会话级静音：打开会话 → 右上角 ⋯ 菜单 → 静音通知（接口由后端同事并行实现中，未就绪时操作会如实报错）。</p>
        </Section>

        <Section title="隐私">
          <p>{ENCRYPTION_DISCLAIMER}。消息通过传输加密保护，服务器可看到明文；端到端加密将于 Phase 5 上线（需独立审计后才宣传）。Secret Chat（按需 E2EE）建设中，Phase 5。</p>
          <ul className="mt-2 list-disc pl-5">
            <li>Access Token 有效期 15 分钟，Refresh Token 30 天轮换</li>
            <li>密码以 bcrypt 哈希存储，永不明文保存</li>
            <li>日志中不记录消息明文、密码与令牌</li>
            <li>文件上传：白名单 + 魔数校验；未做服务端病毒扫描（已明示）</li>
          </ul>
          <div className="mt-3">当前活跃会话：{sessions.length} 个</div>
          <div className="mt-2 flex gap-2">
            <Link href="/profile" className="rounded-full bg-bg3 px-4 py-2 text-text1">拉黑管理 →</Link>
            <Link href="/reports" className="rounded-full bg-bg3 px-4 py-2 text-text1">举报审核 →</Link>
          </div>
          <button onClick={logoutAll} className="mt-3 rounded-full bg-danger px-4 py-2 text-white">
            退出登录（吊销当前会话）
          </button>
        </Section>

        <Section title="外观">
          <div className="flex items-center justify-between">
            <span>深色 / 浅色主题（切换后自动记住，默认浅色）</span>
            <ThemeToggle />
          </div>
          <p className="mt-2">聊天壁纸：占位，暂未实现（不显示假壁纸）。</p>
        </Section>

        <Section title="数据与存储">
          <ul className="list-disc pl-5">
            <li>本地 SQLite 存储（data/messenger-next.db），本机单机模型，多设备云同步为远期目标</li>
            <li>单文件上传建议 ≤100MB（2GB 大文件为远期目标，本地架构做不到）</li>
            <li>草稿仅保存在本机浏览器（localStorage），换设备不跟随</li>
          </ul>
        </Section>

        <Section title="产品规则">
          <ul className="list-disc pl-5">
            <li>编辑消息：发送后 15 分钟内，仅文字消息，仅发送方</li>
            <li>撤回消息：发送后 2 分钟内，仅发送方</li>
            <li>群组人数上限：200 人（Phase 1A 仅数据模型 + 校验函数；群组页为 Phase 2）</li>
            <li>好友请求：30 天未处理自动过期</li>
            <li>Messenger ID：每 30 天最多改一次</li>
          </ul>
        </Section>

        <Section title="关于">
          <p>
            MESSENGER NEXT Phase 1B 本地开发版 · Next.js + SQLite（本地）· 实时用本地 WebSocket ·
            目标部署地区标注：新加坡（SG，仅设计标注，未创建真实资源）
          </p>
          {me && <p className="mt-1">登录账号：{me.email}（{me.public_id}）</p>}
        </Section>
      </div>
    </AppShell>
  );
}
