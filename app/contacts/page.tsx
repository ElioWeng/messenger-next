'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { api, avatarColor, initials, fetchMe, type Me } from '@/lib/client';

interface Friend {
  id: string;
  remark: string | null;
  public_id: string;
  username: string;
  display_name: string;
  bio: string | null;
}

interface FriendRequest {
  id: string;
  requester_id: string;
  addressee_id: string;
  status: string;
  message: string | null;
  display_name: string;
  public_id: string;
  created_at: string;
}

function ContactsInner() {
  const params = useSearchParams();
  const [me, setMe] = useState<Me | null>(null);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [incoming, setIncoming] = useState<FriendRequest[]>([]);
  const [outgoing, setOutgoing] = useState<FriendRequest[]>([]);
  const [q, setQ] = useState(params.get('q') || '');
  const [results, setResults] = useState<Friend[] | null>(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const load = () => {
    api<{ friends: Friend[] }>('/api/friends').then((d) => setFriends(d.friends)).catch(() => {});
    api<{ requests: FriendRequest[] }>('/api/friends/requests?dir=incoming').then((d) =>
      setIncoming(d.requests.filter((r) => r.status === 'pending')),
    ).catch(() => {});
    api<{ requests: FriendRequest[] }>('/api/friends/requests?dir=outgoing').then((d) =>
      setOutgoing(d.requests.filter((r) => r.status === 'pending')),
    ).catch(() => {});
  };

  useEffect(() => {
    fetchMe().then(setMe);
    load();
  }, []);

  const search = async () => {
    if (!q.trim()) {
      setResults(null);
      return;
    }
    try {
      // @用户名：走 /api/users/by-username/[name]（方案 §4.4；未就绪时回退到普通搜索并如实提示）。
      if (q.trim().startsWith('@')) {
        const name = q.trim().slice(1);
        const data = await api<{ user: Friend }>(`/api/users/by-username/${encodeURIComponent(name)}`).catch(() => null);
        if (data?.user) {
          setResults([data.user]);
        } else {
          setResults([]);
          setError('未找到该用户名（若用户名接口尚未上线，也会显示此提示）');
        }
        return;
      }
      const data = await api<{ users: Friend[] }>(`/api/users/search?q=${encodeURIComponent(q)}`);
      setResults(data.users);
    } catch (e) {
      setError(e instanceof Error ? e.message : '搜索失败');
    }
  };

  const addFriend = async (targetId: string) => {
    setError('');
    setMsg('');
    try {
      await api('/api/friends', { method: 'POST', body: JSON.stringify({ target_id: targetId, message: '你好，我是 ' + (me?.display_name || '') }) });
      setMsg('好友申请已发送');
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '发送失败');
    }
  };

  const respond = async (id: string, action: 'accept' | 'reject') => {
    try {
      await api(`/api/friends/requests/${id}/respond`, { method: 'POST', body: JSON.stringify({ action }) });
      setMsg(action === 'accept' ? '已接受好友申请' : '已拒绝好友申请');
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '处理失败');
    }
  };

  const removeFriend = async (id: string, name: string) => {
    if (!confirm(`确定删除好友 ${name} 吗？聊天记录将保留。`)) return;
    await api(`/api/friends/${id}`, { method: 'DELETE' });
    load();
  };

  const openChat = async (peerId: string) => {
    try {
      const data = await api<{ conversation_id: string }>('/api/conversations', {
        method: 'POST',
        body: JSON.stringify({ peer_id: peerId }),
      });
      window.location.href = `/chats/${data.conversation_id}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : '打开会话失败');
    }
  };

  return (
    <AppShell active="contacts">
      <div className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">好友</h1>

        <div className="mt-4 flex gap-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search()}
            placeholder="按 Messenger ID / 邮箱 / 昵称搜索，或输入 @用户名"
            className="min-w-0 flex-1 rounded-full bg-bg3 px-4 py-2.5 outline-none"
          />
          <button onClick={search} className="shrink-0 rounded-full bg-brand px-5 font-semibold text-on-brand">搜索</button>
        </div>
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
        {msg && <p className="mt-2 text-sm text-success">{msg}</p>}

        {/* 我的二维码名片（U-15）：展示名片信息与可复制字段；
            二维码图形本身待接入扫码服务，此处不绘制不可扫的假码。 */}
        {me && (
          <div className="mt-4 rounded-2xl border border-border bg-bg2 p-4">
            <h2 className="font-semibold">我的二维码名片</h2>
            <div className="mt-3 flex items-center gap-4">
              <span className="flex h-16 w-16 items-center justify-center rounded-full text-2xl text-white" style={{ background: avatarColor(me.display_name) }}>
                {initials(me.display_name)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{me.display_name}</div>
                <div className="truncate text-sm text-text2">@{me.username} · {me.public_id}</div>
                <div className="mt-1 flex gap-2">
                  <button
                    onClick={() => { navigator.clipboard?.writeText(`@${me.username}`).catch(() => {}); setMsg('用户名已复制'); }}
                    className="rounded-full bg-bg3 px-3 py-1 text-xs"
                  >
                    复制用户名
                  </button>
                  <button
                    onClick={() => { navigator.clipboard?.writeText(me.public_id).catch(() => {}); setMsg('Messenger ID 已复制'); }}
                    className="rounded-full bg-bg3 px-3 py-1 text-xs"
                  >
                    复制 Messenger ID
                  </button>
                </div>
              </div>
              <div className="flex h-20 w-20 shrink-0 flex-col items-center justify-center rounded-[10px] border border-dashed border-border text-center text-[11px] text-text3">
                二维码
                <br />
                待接入
              </div>
            </div>
          </div>
        )}

        {results !== null && (
          <div className="mt-4 rounded-2xl border border-border">
            <div className="border-b border-border px-4 py-2 text-sm font-semibold">搜索结果（{results.length}）</div>
            {results.length === 0 && <p className="px-4 py-3 text-sm text-text3">没有找到相关用户。请检查 Messenger ID 拼写。</p>}
            {results.map((r) => (
              <div key={r.id} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0">
                <span className="flex h-10 w-10 items-center justify-center rounded-full text-white" style={{ background: avatarColor(r.display_name) }}>
                  {initials(r.display_name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{r.display_name}</span>
                  <span className="block truncate text-xs text-text3">{r.public_id} · @{r.username}</span>
                </span>
                {r.id !== me?.id && <button onClick={() => addFriend(r.id)} className="rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">添加好友</button>}
              </div>
            ))}
          </div>
        )}

        {incoming.length > 0 && (
          <div className="mt-6">
            <h2 className="font-semibold">待处理的好友申请（{incoming.length}）</h2>
            {incoming.map((r) => (
              <div key={r.id} className="mt-2 flex items-center gap-3 rounded-2xl border border-border px-4 py-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full text-white" style={{ background: avatarColor(r.display_name) }}>
                  {initials(r.display_name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{r.display_name}（{r.public_id}）</span>
                  <span className="block truncate text-sm text-text2">{r.message || '请求添加你为好友'}</span>
                </span>
                <button onClick={() => respond(r.id, 'accept')} className="rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">接受</button>
                <button onClick={() => respond(r.id, 'reject')} className="rounded-full bg-bg3 px-3 py-1.5 text-sm">拒绝</button>
              </div>
            ))}
          </div>
        )}

        {outgoing.length > 0 && (
          <div className="mt-6">
            <h2 className="font-semibold">我发出的申请（待对方处理，{outgoing.length}）</h2>
            {outgoing.map((r) => (
              <div key={r.id} className="mt-2 rounded-2xl border border-border px-4 py-3 text-sm text-text2">
                {r.display_name}（{r.public_id}）· 待处理，30 天后过期
              </div>
            ))}
          </div>
        )}

        <div className="mt-6">
          <h2 className="font-semibold">我的好友（{friends.length}）</h2>
          {friends.length === 0 && <p className="mt-2 text-sm text-text3">还没有好友。用上方搜索添加第一位好友吧。</p>}
          {/* 首字母分组（U-15）；在线状态无后端数据来源，1B 不伪造“在线”标记、不做在线置顶。 */}
          {Object.entries(
            [...friends]
              .sort((a, b) => (a.remark || a.display_name).localeCompare(b.remark || b.display_name))
              .reduce<Record<string, Friend[]>>((acc, f) => {
                const key = ((f.remark || f.display_name).trim().charAt(0) || '#').toUpperCase();
                (acc[key] = acc[key] || []).push(f);
                return acc;
              }, {}),
          )
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([letter, group]) => (
              <div key={letter}>
                <div className="mt-4 border-b border-border pb-1 text-xs font-semibold text-text3">{letter}</div>
                {group.map((f) => (
                  <div key={f.id} className="mt-2 flex items-center gap-3 rounded-2xl border border-border px-4 py-3">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full text-white" style={{ background: avatarColor(f.display_name) }}>
                      {initials(f.display_name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{f.remark || f.display_name}</span>
                      <span className="block truncate text-xs text-text3">{f.public_id} · @{f.username}</span>
                    </span>
                    <button onClick={() => openChat(f.id)} className="rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">发消息</button>
                    <button onClick={() => removeFriend(f.id, f.display_name)} className="rounded-full bg-bg3 px-3 py-1.5 text-sm text-danger">删除</button>
                  </div>
                ))}
              </div>
            ))}
        </div>
      </div>
    </AppShell>
  );
}

export default function ContactsPage() {
  return (
    <Suspense>
      <ContactsInner />
    </Suspense>
  );
}
