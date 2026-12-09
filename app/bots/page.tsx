'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import { api } from '@/lib/client';

/* Bot 管理页（Phase 2）：创建 Bot、查看 token（仅创建时显示一次）、
   启用/停用。命令配置与 Mock 测试在详情页 /bots/[id]。
   注意：token 只在创建成功的本次响应里返回，刷新页面后不再可查；
   泄漏后请在详情页吊销（吊销后须重建 Bot 拿新 token）。 */

interface BotItem {
  id: string;
  username: string;
  description: string | null;
  is_active: boolean;
  commands: { command: string; description: string }[];
  created_at: string;
}

export default function BotsPage() {
  const [bots, setBots] = useState<BotItem[] | null>(null);
  const [username, setUsername] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [creating, setCreating] = useState(false);
  const [onceToken, setOnceToken] = useState<{ username: string; token: string } | null>(null);

  const load = () => {
    api<{ bots: BotItem[] }>('/api/bots')
      .then((d) => setBots(Array.isArray(d.bots) ? d.bots : []))
      .catch(() => setBots(null));
  };
  useEffect(load, []);

  const create = async () => {
    setError('');
    setMsg('');
    setOnceToken(null);
    if (!username.trim().endsWith('bot')) {
      setError('Bot 用户名必须以 bot 结尾，例如 helper_bot');
      return;
    }
    setCreating(true);
    try {
      const data = await api<{ bot: BotItem; token: string }>('/api/bots', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), description: description.trim() || undefined }),
      });
      setOnceToken({ username: data.bot.username, token: data.token });
      setMsg(`Bot @${data.bot.username} 已创建。`);
      setUsername('');
      setDescription('');
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败');
    } finally {
      setCreating(false);
    }
  };

  return (
    <AppShell active="bots">
      <div className="mx-auto w-full max-w-xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">🤖 我的 Bot</h1>
        <p className="mt-2 text-sm text-text2">
          本地 Mock Bot：命令在本地应答，不接真实公网 Webhook、不调用 Telegram API。
          创建 Bot 需要邮箱已验证的账号；Bot 只在成员会话内应答，不会主动私聊陌生人。
          传输加密，端到端加密建设中。
        </p>

        <div className="mt-4 flex flex-col gap-3">
          <label className="text-sm">
            Bot 用户名（以 bot 结尾）
            <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="例如 helper_bot"
              className="mt-1 w-full rounded-[10px] border border-border bg-bg2 px-3 py-2 outline-none" />
          </label>
          <label className="text-sm">
            简介（可选，最多 500 字）
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="这个 Bot 能做什么"
              className="mt-1 w-full rounded-[10px] border border-border bg-bg2 px-3 py-2 outline-none" />
          </label>
          {error && <p className="text-sm text-red-500">{error}</p>}
          {msg && <p className="text-sm text-text2">{msg}</p>}
          <button onClick={create} disabled={creating}
            className="rounded-[10px] bg-brand px-4 py-2 font-semibold text-on-brand disabled:opacity-50">
            {creating ? '创建中…' : '创建 Bot'}
          </button>
        </div>

        {onceToken && (
          <div className="mt-4 rounded-[10px] border border-border bg-bg2 p-3">
            <p className="text-sm font-semibold">⚠️ Token 只显示一次，请立即复制保存</p>
            <p className="mt-1 break-all font-mono text-xs">@{onceToken.username}：{onceToken.token}</p>
            <p className="mt-1 text-xs text-text3">服务端只存 token 的 SHA-256 哈希；刷新或离开本页后无法再次查看，泄漏请吊销后重建。</p>
            <button onClick={() => setOnceToken(null)} className="mt-2 rounded-full bg-bg3 px-3 py-1 text-xs">我已保存，隐藏</button>
          </div>
        )}

        <h2 className="mt-6 text-base font-bold">已创建的 Bot</h2>
        {bots === null && <p className="mt-2 text-sm text-text3">加载中…</p>}
        {bots !== null && bots.length === 0 && <p className="mt-2 text-sm text-text3">还没有 Bot，先在上方创建一个。</p>}
        <div className="mt-2 flex flex-col gap-2">
          {(bots ?? []).map((b) => (
            <Link key={b.id} href={`/bots/${b.id}`} className="rounded-[10px] border border-border bg-bg2 px-3 py-2 hover:border-brand">
              <span className="font-semibold">@{b.username}</span>
              <span className="ml-2 text-xs text-text2">{b.is_active ? '启用中' : '已停用'}</span>
              {b.description && <span className="block truncate text-sm text-text2">{b.description}</span>}
              <span className="block text-xs text-text3">命令：/help /start{b.commands.map((c) => ` ${c.command}`).join('')}</span>
            </Link>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
