'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import ChannelSubscribeButton from '@/components/ChannelSubscribeButton';
import { api } from '@/lib/client';

/* 新建频道页（U-18：1B 只做频道，不做群组页）。
   提交 POST /api/channels（方案 §4.4；后端并行实现中）。
   接口未就绪时如实报错，不伪造“创建成功”。 */

interface ChannelRow {
  id: string;
  conversation_id?: string | null;
  title?: string | null;
  username?: string | null;
  subscriber_count?: number | null;
  description?: string | null;
  is_subscribed?: boolean;
  is_owner?: boolean;
}

export default function NewChannelPage() {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [username, setUsername] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [channels, setChannels] = useState<ChannelRow[] | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [created, setCreated] = useState<ChannelRow | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api<{ channels: ChannelRow[] }>('/api/channels')
      .then((d) => setChannels(Array.isArray(d.channels) ? d.channels : []))
      .catch(() => setChannels(null));
  }, []);

  const create = async () => {
    setError('');
    setMsg('');
    if (!title.trim()) {
      setError('请填写频道名称');
      return;
    }
    if (username && !/^[a-z][a-z0-9_]{2,31}$/.test(username)) {
      setError('公开用户名须为 3–32 字符，字母开头，仅含小写字母、数字与下划线');
      return;
    }
    setCreating(true);
    try {
      const data = await api<{ channel?: ChannelRow; conversation_id?: string; id?: string }>('/api/channels', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || undefined,
          username: username.trim() || undefined,
          is_public: isPublic,
        }),
      });
      const convId = data.conversation_id || data.channel?.conversation_id;
      const row: ChannelRow = {
        id: data.channel?.id || data.id || '',
        title: title.trim(),
        conversation_id: convId ?? null,
        username: data.channel?.username ?? (username.trim() || null),
        subscriber_count: 0,
        is_owner: true,
        is_subscribed: false,
      };
      // Phase 2：创建成功后不再自动跳转，改为展示入口（打开频道 / 查看统计 /
      // 订阅状态），让创建者自行选择下一步。
      setCreated(row);
      setMsg('频道已创建。');
      setChannels((cs) => (cs ? [row, ...cs] : [row]));
      setTitle('');
      setDescription('');
      setUsername('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败：频道后端接口尚未就绪');
    } finally {
      setCreating(false);
    }
  };

  return (
    <AppShell active="channels">
      <div className="mx-auto w-full max-w-xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">📣 新建频道</h1>
        <p className="mt-2 text-sm text-text2">
          频道是单向广播：仅管理员可发帖，订阅者只读、可转发；每帖有浏览计数。
          频道统计已上线（仅频道管理员可见）；讨论组（评论）挂接为 Phase 3 内容。
        </p>

        <div className="mt-4 flex flex-col gap-3">
          <label className="text-sm">频道名称（必填）
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="如：每日英语一句" className="mt-1 w-full rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          <label className="text-sm">简介
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="频道是做什么的？" className="mt-1 w-full rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          <label className="text-sm">公开用户名（可选，公开链接用）
            <span className="mt-1 flex items-center gap-1">
              <span className="text-text3">@</span>
              <input value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} placeholder="如 daily_english" className="min-w-0 flex-1 rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
            </span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
            公开频道（任何人可搜索并订阅；关闭则仅凭邀请链接加入）
          </label>
          {error && <p className="text-sm text-danger">{error}</p>}
          {msg && <p className="text-sm text-success">{msg}</p>}
          {created && (
            <div className="rounded-2xl border border-border bg-bg2 px-4 py-3">
              <p className="font-semibold">「{created.title}」已创建</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {created.conversation_id && (
                  <Link href={`/chats/${created.conversation_id}`} className="rounded-full bg-brand px-4 py-2 text-sm font-semibold text-on-brand">打开频道</Link>
                )}
                {created.id && (
                  <Link href={`/chats/channels/${created.id}/stats`} className="rounded-full bg-bg3 px-4 py-2 text-sm">查看频道统计</Link>
                )}
                <ChannelSubscribeButton
                  channelId={created.id}
                  initialSubscribed={false}
                  isOwner
                  initialCount={0}
                />
              </div>
              <p className="mt-2 text-xs text-text3">你是频道主，无需订阅自己的频道；统计页仅管理员可见。</p>
            </div>
          )}
          <button onClick={create} disabled={creating} className="rounded-full bg-brand py-3 font-semibold text-on-brand disabled:opacity-50">
            {creating ? '创建中…' : '创建频道'}
          </button>
        </div>

        <div className="mt-8">
          <h2 className="font-semibold">我的频道</h2>
          {channels === null && (
            <p className="mt-2 rounded-2xl border border-border px-4 py-3 text-sm text-text3">
              频道后端接口尚未就绪，暂无频道数据（列表为空态，非故障）。
            </p>
          )}
          {channels !== null && channels.length === 0 && (
            <p className="mt-2 text-sm text-text3">你还没有创建或订阅任何频道。</p>
          )}
          {(channels || []).map((c) => (
            <div key={c.id} className="mt-2 flex items-center gap-3 rounded-2xl border border-border px-4 py-3">
              <span className="text-2xl">📣</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{c.title || '频道'}</span>
                <span className="block truncate text-xs text-text3">
                  {c.username ? `@${c.username} · ` : ''}{typeof c.subscriber_count === 'number' ? `${c.subscriber_count} 位订阅者` : '订阅数待接口返回'}
                </span>
              </span>
              {c.conversation_id ? (
                <Link href={`/chats/${c.conversation_id}`} className="rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">打开</Link>
              ) : null}
              {c.id && (
                <Link href={`/chats/channels/${c.id}/stats`} className="rounded-full bg-bg3 px-3 py-1.5 text-sm">统计</Link>
              )}
              {c.id && (
                <ChannelSubscribeButton
                  channelId={c.id}
                  initialSubscribed={!!c.is_subscribed}
                  isOwner={!!c.is_owner}
                  initialCount={typeof c.subscriber_count === 'number' ? c.subscriber_count : 0}
                  onChange={(subscribed, subscriberCount) =>
                    setChannels((cs) =>
                      (cs || []).map((x) =>
                        x.id === c.id ? { ...x, is_subscribed: subscribed, subscriber_count: subscriberCount } : x,
                      ),
                    )
                  }
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
