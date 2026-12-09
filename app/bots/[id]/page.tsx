'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import { api } from '@/lib/client';

/* Bot 详情页（Phase 2）：命令配置（/help、/start 为保留命令，不可自定义）、
   启用/停用、吊销 token、Mock webhook 测试（在自己的会话里发 /help）。
   Mock 测试需要一个你已是成员的会话 id（例如与 Alice 的 1v1 会话），
   可在 /chats 列表页地址栏复制会话 id。 */

interface BotDetail {
  id: string;
  username: string;
  description: string | null;
  is_active: boolean;
  commands: { command: string; description: string }[];
}

interface CmdDraft {
  command: string;
  description: string;
}

export default function BotDetailPage() {
  const params = useParams();
  const id = String(params.id ?? '');
  const [bot, setBot] = useState<BotDetail | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [drafts, setDrafts] = useState<CmdDraft[]>([{ command: '', description: '' }]);
  const [conversationId, setConversationId] = useState('');
  const [mockResult, setMockResult] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    api<{ bot: BotDetail }>(`/api/bots/${id}`)
      .then((d) => {
        setBot(d.bot);
        setDrafts(d.bot.commands.length ? d.bot.commands.map((c) => ({ ...c })) : [{ command: '', description: '' }]);
      })
      .catch((e) => setError(e instanceof Error ? e.message : '加载失败'));
  };
  useEffect(load, [id]);

  const saveCommands = async () => {
    setError('');
    setMsg('');
    const commands = drafts.filter((c) => c.command.trim() && c.description.trim());
    setBusy(true);
    try {
      const data = await api<{ commands: { command: string; description: string }[] }>(`/api/bots/${id}/commands`, {
        method: 'POST',
        body: JSON.stringify({ commands }),
      });
      setDrafts(data.commands.length ? data.commands.map((c) => ({ ...c })) : [{ command: '', description: '' }]);
      setMsg('命令已保存（/help 与 /start 为保留命令，始终可用）。');
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async () => {
    if (!bot) return;
    setBusy(true);
    try {
      const data = await api<{ bot: BotDetail }>(`/api/bots/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !bot.is_active }),
      });
      setBot(data.bot);
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!window.confirm('确定吊销该 Bot 的 token 吗？旧 token 立即失效，且无法恢复。')) return;
    setBusy(true);
    try {
      await api(`/api/bots/${id}`, { method: 'PATCH', body: JSON.stringify({ revoke_token: true }) });
      setMsg('Token 已吊销。如需继续使用该 Bot，请重建一个新 Bot。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '吊销失败');
    } finally {
      setBusy(false);
    }
  };

  const mockHelp = async () => {
    setError('');
    setMockResult('');
    if (!conversationId.trim()) {
      setError('请先填写一个你已是成员的会话 id');
      return;
    }
    setBusy(true);
    try {
      const data = await api<{ replied: boolean; text: string | null }>(`/api/bots/${id}/webhook`, {
        method: 'POST',
        body: JSON.stringify({ conversation_id: conversationId.trim(), text: '/help' }),
      });
      setMockResult(data.replied ? `Mock 回复已写入会话：\n${data.text ?? ''}` : 'Bot 未回复（非命令文本不回复）');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Mock 测试失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell active="bots">
      <div className="mx-auto w-full max-w-xl flex-1 overflow-y-auto px-4 py-6">
        <Link href="/bots" className="text-sm text-text2">← 返回我的 Bot</Link>
        {error && <p className="mt-2 text-sm text-red-500">{error}</p>}
        {msg && <p className="mt-2 text-sm text-text2">{msg}</p>}
        {!bot && !error && <p className="mt-4 text-sm text-text3">加载中…</p>}
        {bot && (
          <>
            <h1 className="mt-2 text-xl font-bold">@{bot.username}</h1>
            <p className="mt-1 text-sm text-text2">{bot.description ?? '（暂无简介）'} · {bot.is_active ? '启用中' : '已停用'}</p>
            <div className="mt-3 flex gap-2">
              <button onClick={toggleActive} disabled={busy} className="rounded-[10px] bg-brand px-4 py-2 text-sm font-semibold text-on-brand disabled:opacity-50">
                {bot.is_active ? '停用 Bot' : '启用 Bot'}
              </button>
              <button onClick={revoke} disabled={busy} className="rounded-[10px] bg-bg3 px-4 py-2 text-sm disabled:opacity-50">吊销 token</button>
            </div>

            <h2 className="mt-6 text-base font-bold">命令配置</h2>
            <p className="mt-1 text-xs text-text3">/help 与 /start 为保留命令，不可自定义、不可删除；自定义命令格式 /小写字母数字下划线。</p>
            <div className="mt-2 flex flex-col gap-2">
              {drafts.map((d, i) => (
                <div key={i} className="flex gap-2">
                  <input value={d.command} placeholder="/ping"
                    onChange={(e) => setDrafts((ds) => ds.map((x, j) => (j === i ? { ...x, command: e.target.value } : x)))}
                    className="w-32 rounded-[10px] border border-border bg-bg2 px-3 py-2 text-sm outline-none" />
                  <input value={d.description} placeholder="命令说明"
                    onChange={(e) => setDrafts((ds) => ds.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))}
                    className="flex-1 rounded-[10px] border border-border bg-bg2 px-3 py-2 text-sm outline-none" />
                  <button onClick={() => setDrafts((ds) => ds.filter((_, j) => j !== i))} className="rounded-full bg-bg3 px-3 text-sm">✕</button>
                </div>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <button onClick={() => setDrafts((ds) => [...ds, { command: '', description: '' }])} className="rounded-[10px] bg-bg3 px-3 py-2 text-sm">+ 加一条</button>
              <button onClick={saveCommands} disabled={busy} className="rounded-[10px] bg-brand px-4 py-2 text-sm font-semibold text-on-brand disabled:opacity-50">保存命令</button>
            </div>

            <h2 className="mt-6 text-base font-bold">Mock 测试</h2>
            <p className="mt-1 text-xs text-text3">本地 Mock：以你的身份在指定会话里向 Bot 发 /help，Bot 的回复会写入该会话（须为你已是成员的会话）。</p>
            <div className="mt-2 flex gap-2">
              <input value={conversationId} onChange={(e) => setConversationId(e.target.value)} placeholder="会话 id（/chats/… 地址栏）"
                className="flex-1 rounded-[10px] border border-border bg-bg2 px-3 py-2 text-sm outline-none" />
              <button onClick={mockHelp} disabled={busy} className="rounded-[10px] bg-brand px-4 py-2 text-sm font-semibold text-on-brand disabled:opacity-50">发 /help 测试</button>
            </div>
            {mockResult && <pre className="mt-2 whitespace-pre-wrap rounded-[10px] bg-bg2 p-3 text-sm">{mockResult}</pre>}
          </>
        )}
      </div>
    </AppShell>
  );
}
