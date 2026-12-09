'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import ChannelSubscribeButton from '@/components/ChannelSubscribeButton';
import { api, timeLabel, avatarColor, initials } from '@/lib/client';
import type { ConvItem } from '@/components/ConversationList';
import type { ChatMessage } from '@/components/ChatWindow';

/* 全局搜索（U-14 基础版）：聊天 / 消息 / 联系人 / 频道 / 用户名分类结果。
   消息结果可点击跳转到所在会话并定位原消息。
   频道与用户名分类依赖后端 1B 接口（/api/channels、/api/users/by-username/[name]），
   未就绪时如实显示空态，不伪造结果。 */

interface SearchUser {
  id: string;
  public_id: string;
  username: string;
  display_name: string;
  bio: string | null;
}

interface ChannelRow {
  id: string;
  conversation_id?: string | null;
  title?: string | null;
  username?: string | null;
  subscriber_count?: number | null;
  is_subscribed?: boolean;
  is_owner?: boolean;
}

function SearchInner() {
  const params = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const [convs, setConvs] = useState<ConvItem[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [users, setUsers] = useState<SearchUser[]>([]);
  const [channels, setChannels] = useState<ChannelRow[] | null>(null);
  const [byUsername, setByUsername] = useState<SearchUser | null>(null);
  const [usernameState, setUsernameState] = useState<'idle' | 'found' | 'notfound'>('idle');
  const [loading, setLoading] = useState(false);

  const run = async (query: string) => {
    const queryText = query.trim();
    if (!queryText) return;
    setLoading(true);
    try {
      const [convRes, msgRes, userRes] = await Promise.allSettled([
        api<{ conversations: ConvItem[] }>('/api/conversations'),
        api<{ messages: ChatMessage[] }>(`/api/messages/search?q=${encodeURIComponent(queryText)}`),
        api<{ users: SearchUser[] }>(`/api/users/search?q=${encodeURIComponent(queryText.replace(/^@/, ''))}`),
      ]);
      if (convRes.status === 'fulfilled') {
        const needle = queryText.toLowerCase();
        setConvs(
          convRes.value.conversations.filter((c) =>
            (c.peer?.display_name || c.title || '').toLowerCase().includes(needle),
          ),
        );
      }
      if (msgRes.status === 'fulfilled') setMessages(msgRes.value.messages);
      if (userRes.status === 'fulfilled') setUsers(userRes.value.users);
      const ch = await api<{ channels: ChannelRow[] }>('/api/channels').catch(() => null);
      if (ch) {
        const needle = queryText.toLowerCase();
        setChannels(
          (ch.channels || []).filter((c) => (c.title || '').toLowerCase().includes(needle)),
        );
      } else {
        setChannels(null);
      }
      if (queryText.startsWith('@')) {
        const name = queryText.slice(1);
        const u = await api<{ user: SearchUser }>(`/api/users/by-username/${encodeURIComponent(name)}`).catch(() => null);
        if (u?.user) {
          setByUsername(u.user);
          setUsernameState('found');
        } else {
          setByUsername(null);
          setUsernameState('notfound');
        }
      } else {
        setByUsername(null);
        setUsernameState('idle');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (params.get('q')) run(params.get('q') || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const section = (title: string, count: number | null, body: React.ReactNode) => (
    <section className="mt-6">
      <h2 className="font-semibold">
        {title}
        {count !== null ? `（${count}）` : ''}
      </h2>
      <div className="mt-2 rounded-2xl border border-border">
        {body}
      </div>
    </section>
  );

  return (
    <AppShell active="chats">
      <div className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">全局搜索</h1>
        <form
          className="mt-4 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(q);
          }}
        >
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索聊天、消息、联系人、频道，或输入 @用户名"
            className="min-w-0 flex-1 rounded-full bg-bg3 px-4 py-2.5 outline-none"
          />
          <button type="submit" className="shrink-0 rounded-full bg-brand px-5 font-semibold text-on-brand">搜索</button>
        </form>
        {loading && <p className="mt-4 text-sm text-text3">搜索中…</p>}

        {section('聊天', convs.length, (
          <>
            {convs.length === 0 && <p className="px-4 py-3 text-sm text-text3">没有匹配的聊天。</p>}
            {convs.map((c) => (
              <Link key={c.id} href={`/chats/${c.id}`} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0 hover:bg-bg2">
                <span className="flex h-10 w-10 items-center justify-center rounded-full text-white" style={{ background: avatarColor(c.peer?.display_name || c.title || '?') }}>
                  {initials(c.peer?.display_name || c.title || '?')}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{c.peer?.display_name || c.title || '会话'}</span>
                  <span className="block truncate text-xs text-text3">{c.last_message_preview || '暂无消息'}</span>
                </span>
              </Link>
            ))}
          </>
        ))}

        {section('消息', messages.length, (
          <>
            {messages.length === 0 && <p className="px-4 py-3 text-sm text-text3">没有匹配的消息（仅支持子串搜索）。</p>}
            {messages.map((m) => (
              <Link
                key={m.id}
                href={`/chats/${m.conversation_id}?highlight=${m.id}`}
                className="block border-b border-border px-4 py-3 last:border-0 hover:bg-bg2"
              >
                <span className="block truncate text-sm">{m.body?.slice(0, 120) || '[媒体消息]'}</span>
                <span className="mt-0.5 block text-xs text-text3">{timeLabel(m.created_at)} · 点击跳转到原消息 →</span>
              </Link>
            ))}
          </>
        ))}

        {section('联系人', users.length, (
          <>
            {users.length === 0 && <p className="px-4 py-3 text-sm text-text3">没有匹配的联系人。</p>}
            {users.map((u) => (
              <div key={u.id} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0">
                <span className="flex h-10 w-10 items-center justify-center rounded-full text-white" style={{ background: avatarColor(u.display_name) }}>
                  {initials(u.display_name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{u.display_name}</span>
                  <span className="block truncate text-xs text-text3">{u.public_id} · @{u.username}</span>
                </span>
                <Link href={`/contacts?q=${encodeURIComponent(u.public_id)}`} className="rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">查看</Link>
              </div>
            ))}
          </>
        ))}

        {section('频道', channels === null ? null : channels.length, (
          <>
            {channels === null && <p className="px-4 py-3 text-sm text-text3">频道后端接口尚未就绪，暂无频道数据。</p>}
            {channels !== null && channels.length === 0 && <p className="px-4 py-3 text-sm text-text3">没有匹配的频道。</p>}
            {(channels || []).map((c) => (
              <div key={c.id} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0">
                <span className="text-2xl">📣</span>
                {c.conversation_id ? (
                  <Link href={`/chats/${c.conversation_id}`} className="min-w-0 flex-1 hover:underline">
                    <span className="block truncate font-semibold">{c.title || '频道'}</span>
                    <span className="block truncate text-xs text-text3">
                      {c.username ? `@${c.username} · ` : ''}{typeof c.subscriber_count === 'number' ? `${c.subscriber_count} 位订阅者` : ''}
                    </span>
                  </Link>
                ) : (
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{c.title || '频道'}</span>
                    <span className="block text-xs text-text3">该频道尚未关联会话，暂无法打开。</span>
                  </span>
                )}
                {/* Phase 2：频道订阅/取消订阅入口。注意：/api/channels 只返回“我拥有/
                    已订阅的频道”，无公开频道发现接口，故此处只能对已知的频道退订或
                    （退订后本页原地保留该行时）重新订阅；发现陌生公开频道仍需后续接口。 */}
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
              </div>
            ))}
          </>
        ))}

        {q.trim().startsWith('@') &&
          section('用户名', usernameState === 'found' ? 1 : 0, (
            <>
              {usernameState === 'idle' && <p className="px-4 py-3 text-sm text-text3">输入 @用户名 后搜索。</p>}
              {usernameState === 'notfound' && (
                <p className="px-4 py-3 text-sm text-text3">
                  未找到该用户名（若用户名接口尚未上线，也会显示此提示）。
                </p>
              )}
              {usernameState === 'found' && byUsername && (
                <div className="flex items-center gap-3 px-4 py-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full text-white" style={{ background: avatarColor(byUsername.display_name) }}>
                    {initials(byUsername.display_name)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{byUsername.display_name}</span>
                    <span className="block truncate text-xs text-text3">{byUsername.public_id} · @{byUsername.username}</span>
                  </span>
                  <Link href={`/contacts?q=${encodeURIComponent(byUsername.public_id)}`} className="rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">查看</Link>
                </div>
              )}
            </>
          ))}
      </div>
    </AppShell>
  );
}

export default function SearchPage() {
  return (
    <Suspense>
      <SearchInner />
    </Suspense>
  );
}
