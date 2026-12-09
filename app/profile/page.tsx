'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import { api, fetchMe, type Me, avatarColor, initials, timeLabel } from '@/lib/client';
import type { ChatMessage } from '@/components/ChatWindow';

/* 个人资料页（U-16）：@username 可点击复制、公开链接（文本展示，公开资料页待后端上线，
   不做指向不存在页面的假链接）、媒体 / 文件 / 链接 Tab（用真实消息搜索接口聚合
   本人会话中的共享内容）、拉黑管理（真实 /api/blocks 数据）。 */

interface BlockRow {
  id: string;
  reason: string | null;
  created_at: string;
  public_id: string;
  display_name: string;
}

type MediaTab = 'media' | 'files' | 'links';

export default function ProfilePage() {
  const [me, setMe] = useState<Me | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [region, setRegion] = useState('');
  const [newPublicId, setNewPublicId] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [tab, setTab] = useState<MediaTab>('media');
  const [tabItems, setTabItems] = useState<ChatMessage[]>([]);
  const [tabLoading, setTabLoading] = useState(false);
  const [blocks, setBlocks] = useState<BlockRow[]>([]);

  useEffect(() => {
    fetchMe().then((m) => {
      if (m) {
        setMe(m);
        setDisplayName(m.display_name);
        setBio(m.bio || '');
        setRegion(m.region || '');
        setNewPublicId(m.public_id);
      }
    });
    api<{ blocks: BlockRow[] }>('/api/blocks').then((d) => setBlocks(d.blocks)).catch(() => {});
  }, []);

  const loadTab = async (t: MediaTab) => {
    setTab(t);
    setTabLoading(true);
    try {
      if (t === 'links') {
        const data = await api<{ messages: ChatMessage[] }>(`/api/messages/search?q=${encodeURIComponent('http')}`);
        setTabItems(data.messages.filter((m) => m.type === 'text' && (m.body || '').includes('http')));
      } else {
        // 媒体消息正文为含 attachment_id 的 JSON，用子串搜索聚合（真实接口数据）。
        const data = await api<{ messages: ChatMessage[] }>(`/api/messages/search?q=${encodeURIComponent('attachment_id')}`);
        setTabItems(
          data.messages.filter((m) =>
            t === 'media' ? m.type === 'image' || m.type === 'video' : m.type === 'file' || m.type === 'audio',
          ),
        );
      }
    } catch {
      setTabItems([]);
    } finally {
      setTabLoading(false);
    }
  };

  useEffect(() => {
    loadTab('media');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      setError('复制失败，请手动选择复制');
    }
  };

  const save = async () => {
    if (!me) return;
    setError('');
    setMsg('');
    try {
      const body: Record<string, string> = { display_name: displayName, bio, region };
      if (newPublicId !== me.public_id) body.public_id = newPublicId;
      await api(`/api/users/${me.id}`, { method: 'PATCH', body: JSON.stringify(body) });
      setMsg('资料已保存');
      fetchMe().then(setMe);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    }
  };

  const unblock = async (id: string) => {
    await api(`/api/blocks?blocked_id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    setBlocks((b) => b.filter((x) => x.id !== id));
  };

  return (
    <AppShell active="profile">
      <div className="mx-auto w-full max-w-xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">个人资料</h1>
        {me && (
          <div className="mt-4 flex items-center gap-4 rounded-2xl border border-border bg-bg2 p-4">
            <span className="flex h-16 w-16 items-center justify-center rounded-full text-2xl text-white" style={{ background: avatarColor(me.display_name) }}>
              {initials(me.display_name)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-lg font-semibold">{me.display_name}</div>
              <div className="text-sm text-text2">Messenger ID：{me.public_id}</div>
              <button
                onClick={() => copy(`@${me.username}`, '用户名已复制')}
                className="text-sm text-brand-text hover:underline"
                title="点击复制用户名"
              >
                @{me.username}（点击复制）
              </button>
              {copied && <span className="ml-2 text-xs text-success">{copied}</span>}
              <div className="mt-1 text-sm text-text2">
                公开链接：@{me.username}（公开资料页待后端上线，暂不可访问）
              </div>
              <div className="text-sm text-text2">{me.email}</div>
            </div>
          </div>
        )}

        {/* 媒体 / 文件 / 链接 Tab：本人全部会话中的共享内容汇总 */}
        <div className="mt-4 rounded-2xl border border-border p-4">
          <h2 className="font-semibold">共享内容</h2>
          <div className="mt-2 flex gap-1.5 text-sm">
            {([['media', '媒体'], ['files', '文件'], ['links', '链接']] as [MediaTab, string][]).map(([k, label]) => (
              <button
                key={k}
                onClick={() => loadTab(k)}
                className={`rounded-full px-3 py-1 ${tab === k ? 'bg-brand font-semibold text-on-brand' : 'bg-bg3 text-text2'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {tabLoading && <p className="mt-3 text-sm text-text3">加载中…</p>}
          {!tabLoading && tabItems.length === 0 && (
            <p className="mt-3 text-sm text-text3">这里还没有内容（仅聚合你参与的会话中的真实消息）。</p>
          )}
          <ul className="mt-2">
            {tabItems.slice(0, 20).map((m) => (
              <li key={m.id} className="border-t border-border py-2 text-sm first:border-0">
                <Link href={`/chats/${m.conversation_id}?highlight=${m.id}`} className="block hover:text-brand-text-text">
                  <span className="block truncate">
                    {m.type === 'image' ? '🖼️ 图片' : m.type === 'video' ? '🎬 视频' : m.type === 'file' ? `📎 ${m.attachment?.file_name || '文件'}` : m.type === 'audio' ? '🎤 语音' : m.body?.slice(0, 100)}
                  </span>
                  <span className="text-xs text-text3">{timeLabel(m.created_at)} · 点击跳转到原消息 →</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-4 flex flex-col gap-3">
          <label className="text-sm">昵称（1–32 字）
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="mt-1 w-full rounded-xl bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          <label className="text-sm">简介（最多 200 字）
            <textarea value={bio} onChange={(e) => setBio(e.target.value)} rows={3} className="mt-1 w-full rounded-xl bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          <label className="text-sm">地区（可选）
            <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="如 CN-GD" className="mt-1 w-full rounded-xl bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          <label className="text-sm">Messenger ID（MN + 8 位数字，每 30 天最多改一次）
            <input value={newPublicId} onChange={(e) => setNewPublicId(e.target.value.toUpperCase())} className="mt-1 w-full rounded-xl bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          {error && <p className="text-sm text-danger">{error}</p>}
          {msg && <p className="text-sm text-success">{msg}</p>}
          <button onClick={save} className="rounded-full bg-brand py-3 font-semibold text-on-brand">保存资料</button>
          <p className="text-xs text-text3">头像：Phase 1A 使用首字母占位头像（头像上传走 /api/upload，绑定资料头像为 Phase 1B 事项）。</p>
        </div>

        {/* 隐私入口（U-16）：静音在会话头栏操作；拉黑列表真实数据；举报走审核页 */}
        <div className="mt-4 rounded-2xl border border-border p-4">
          <h2 className="font-semibold">隐私与安全</h2>
          <p className="mt-2 text-sm text-text2">会话静音：打开会话 → 右上角 ⋯ 菜单 → 静音通知。举报：消息 ⋯ 菜单 → 举报，或前往举报审核页。</p>
          <div className="mt-3 flex gap-2 text-sm">
            <Link href="/reports" className="rounded-full bg-bg3 px-4 py-2">举报审核 →</Link>
            <Link href="/settings" className="rounded-full bg-bg3 px-4 py-2">隐私设置 →</Link>
          </div>
          <h3 className="mt-4 font-semibold">已拉黑（{blocks.length}）</h3>
          {blocks.length === 0 && <p className="mt-1 text-sm text-text3">没有拉黑任何人。</p>}
          {blocks.map((b) => (
            <div key={b.id} className="mt-2 flex items-center gap-3 rounded-xl border border-border px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{b.display_name}（{b.public_id}）</span>
              <button onClick={() => unblock(b.id)} className="rounded-full bg-bg3 px-3 py-1 text-danger">取消拉黑</button>
            </div>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
