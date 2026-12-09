'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { api, timeLabel, avatarColor, initials } from '@/lib/client';

/* 会话列表（U-03 文件夹 Tabs / U-04 置顶·静音·草稿·频道订阅数 / U-05 已归档）。
   过滤规则（Phase 1B 补充，后端状态字段已就绪、列表路由本身未改）：
   - 归档：GET /api/conversations 不返回 is_archived（实测归档后仍返回该会话），
     故 UI 层以“归档操作回执 + 本机持久化快照”过滤：归档成功后把会话记入
     localStorage（mn-archived-v1），主列表排除、已归档入口查看、可取消归档恢复。
     局限：别处归档的会话本机无法得知（无归档列表接口），仍会出现在主列表——
     需后端在列表响应中返回 is_archived 或提供归档列表接口才能根治（已记入遗留问题）。
     若列表某天返回了 is_archived / folder_id，也一并采信。
   - 文件夹：GET /api/folders 返回各文件夹的 conversation_ids；预设 Tabs
     （全部/个人/群组/频道/未读）按类型/未读过滤，后端文件夹以 folder_id 为键
     成为附加 Tabs，选中只显示该 folder 的会话；⋯ 菜单可把会话移入/移出文件夹。
   - 频道：GET /api/channels；置顶/静音/归档：POST /api/conversations/[id]/pin|mute|archive。
   - 草稿：本机 localStorage（mn-draft-<会话 id>），仅本机可见。
   - @提及角标：无后端数据来源，1B 不渲染、不伪造。 */

export interface ConvItem {
  id: string;
  type: string;
  title: string | null;
  last_message_preview: string | null;
  last_message_at: string | null;
  unread_count: number;
  is_pinned?: boolean;
  is_muted?: boolean;
  is_archived?: boolean;
  folder_id?: string | null;
  peer: { id: string; public_id: string; display_name: string } | null;
}

// Route A 简化版总开关：列表只显示一对一（direct）会话，隐藏文件夹
// Tabs、自定义文件夹、频道/群组新建入口；置顶/静音/归档/备注/拉黑按 Ma
// 的默认决定保留。代码与数据不删，改回 false 即恢复。
const SIMPLIFIED = true;

type PresetFolder = 'all' | 'direct' | 'group' | 'channel' | 'unread';

// 简化版只留“全部 / 未读”两个预设（“个人”与“全部”等价，群组/频道已隐藏）。
const PRESETS: { key: PresetFolder; label: string }[] = SIMPLIFIED
  ? [
      { key: 'all', label: '全部' },
      { key: 'unread', label: '未读' },
    ]
  : [
      { key: 'all', label: '全部' },
      { key: 'direct', label: '个人' },
      { key: 'group', label: '群组' },
      { key: 'channel', label: '频道' },
      { key: 'unread', label: '未读' },
    ];

interface ChannelRow {
  id: string;
  conversation_id?: string | null;
  title?: string | null;
  subscriber_count?: number | null;
}

interface FolderRow {
  id: string;
  name: string;
  icon?: string | null;
  conversation_ids: string[];
}

interface ArchivedSnapshot {
  id: string;
  name: string;
  type: string;
  preview: string | null;
  time: string | null;
}

const ARCHIVED_KEY = 'mn-archived-v1';

function readDraft(id: string): string {
  try {
    return localStorage.getItem(`mn-draft-${id}`) || '';
  } catch {
    return '';
  }
}

function readArchived(): Record<string, ArchivedSnapshot> {
  try {
    return JSON.parse(localStorage.getItem(ARCHIVED_KEY) || '{}') as Record<string, ArchivedSnapshot>;
  } catch {
    return {};
  }
}

function convName(c: ConvItem): string {
  return c.peer?.display_name || c.title || '会话';
}

export default function ConversationList({ convs, activeId }: { convs: ConvItem[]; activeId?: string }) {
  const [folder, setFolder] = useState<string>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [showNewMenu, setShowNewMenu] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [channels, setChannels] = useState<ChannelRow[] | null>(null);
  const [folders, setFolders] = useState<FolderRow[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pinnedOverride, setPinnedOverride] = useState<Record<string, boolean>>({});
  const [mutedOverride, setMutedOverride] = useState<Record<string, boolean>>({});
  const [archivedMap, setArchivedMap] = useState<Record<string, ArchivedSnapshot>>({});
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const loadFolders = () => {
    api<{ folders: FolderRow[] }>('/api/folders')
      .then((d) => setFolders(Array.isArray(d.folders) ? d.folders : []))
      .catch(() => setFolders(null)); // 后端未就绪：如实记为不可用，不造假数据
  };

  useEffect(() => {
    // Route A 简化版：不拉频道与文件夹数据（入口已隐藏）。
    if (SIMPLIFIED) {
      setChannels([]);
      setFolders([]);
      setArchivedMap(readArchived());
      return;
    }
    api<{ channels: ChannelRow[] }>('/api/channels')
      .then((d) => setChannels(Array.isArray(d.channels) ? d.channels : []))
      .catch(() => setChannels(null));
    loadFolders();
    setArchivedMap(readArchived());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const d: Record<string, string> = {};
    for (const c of convs) {
      const v = readDraft(c.id);
      if (v) d[c.id] = v;
    }
    setDrafts(d);
  }, [convs]);

  const persistArchived = (next: Record<string, ArchivedSnapshot>) => {
    setArchivedMap(next);
    try {
      localStorage.setItem(ARCHIVED_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  };

  const isPinned = (c: ConvItem) => pinnedOverride[c.id] ?? !!c.is_pinned;
  const isMuted = (c: ConvItem) => mutedOverride[c.id] ?? !!c.is_muted;
  // 归档判定（Phase 2 根治）：服务端为准；本机快照只补服务端没有的行
  // （列表未返回 is_archived 字段时才看快照，避免别处取消归档后本机
  // 快照仍把会话挡在主列表外）。
  const isArchived = (c: ConvItem) =>
    c.is_archived === true || (c.is_archived === undefined && !!archivedMap[c.id]);

  const channelSubs = useMemo(() => {
    const m = new Map<string, number>();
    for (const ch of channels || []) {
      if (ch.conversation_id && typeof ch.subscriber_count === 'number') m.set(ch.conversation_id, ch.subscriber_count);
    }
    return m;
  }, [channels]);

  const selectedFolderRow = folder.startsWith('folder:') ? (folders || []).find((f) => f.id === folder.slice(7)) : null;

  const visible = useMemo(() => {
    // 已归档会话不得出现在主列表（UI 层过滤）。
    // Route A 简化版：只显示一对一（direct）会话；群/频道/Saved 不再列出。
    // 归档快照 mn-archived-v1 的处理：归档功能本身保留，已归档的 1v1 会话
    // 仍可从下方“已归档”入口查看与恢复，不会“消失”；快照里 type 不是
    // direct 的旧条目直接忽略，不再在归档视图里造出群/频道行。
    const directOnly = (c: ConvItem) => !SIMPLIFIED || c.type === 'direct';
    const active = convs.filter((c) => !isArchived(c) && directOnly(c));
    const archivedLive = convs.filter((c) => isArchived(c) && directOnly(c));
    const archivedFromSnapshots: ConvItem[] = Object.values(archivedMap)
      .filter((s) => s.type === 'direct' || !SIMPLIFIED)
      .filter((s) => !archivedLive.some((c) => c.id === s.id))
      .map((s) => ({
        id: s.id,
        type: s.type,
        title: s.name,
        last_message_preview: s.preview,
        last_message_at: s.time,
        unread_count: 0,
        peer: null,
      }));
    const archived = [...archivedLive, ...archivedFromSnapshots];
    let list = showArchived ? archived : active;
    if (folder === 'direct') list = list.filter((c) => c.type === 'direct');
    if (folder === 'group') list = list.filter((c) => c.type === 'group');
    if (folder === 'channel') list = list.filter((c) => c.type === 'channel');
    if (folder === 'unread') list = list.filter((c) => c.unread_count > 0);
    if (selectedFolderRow) {
      const ids = new Set(selectedFolderRow.conversation_ids);
      list = list.filter((c) => ids.has(c.id) || c.folder_id === selectedFolderRow.id);
    }
    const pinned = list.filter(isPinned);
    const rest = list.filter((c) => !isPinned(c));
    return { pinned, rest, active, archived };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convs, folder, showArchived, archivedMap, pinnedOverride, mutedOverride, folders]);

  const unreadTotal = visible.active.reduce((a, c) => a + c.unread_count, 0);
  const archivedCount = visible.archived.length;

  const toggleFlag = async (c: ConvItem, kind: 'pin' | 'mute' | 'archive') => {
    setError('');
    setMsg('');
    setMenuFor(null);
    const prevPinned = pinnedOverride[c.id];
    const prevMuted = mutedOverride[c.id];
    if (kind === 'pin') setPinnedOverride((s) => ({ ...s, [c.id]: !isPinned(c) }));
    if (kind === 'mute') setMutedOverride((s) => ({ ...s, [c.id]: !isMuted(c) }));
    try {
      const data = await api<{ is_archived?: boolean }>(`/api/conversations/${c.id}/${kind}`, { method: 'POST' });
      if (kind === 'archive') {
        if (data.is_archived) {
          const next = {
            ...archivedMap,
            [c.id]: { id: c.id, name: convName(c), type: c.type, preview: c.last_message_preview, time: c.last_message_at },
          };
          persistArchived(next);
          setMsg(`已归档「${convName(c)}」，可从“已归档”入口查看与恢复`);
        } else {
          const next = { ...archivedMap };
          delete next[c.id];
          persistArchived(next);
          setMsg(`已取消归档「${convName(c)}」`);
        }
      }
    } catch {
      if (kind === 'pin') setPinnedOverride((s) => ({ ...s, [c.id]: prevPinned ?? !!c.is_pinned }));
      if (kind === 'mute') setMutedOverride((s) => ({ ...s, [c.id]: prevMuted ?? !!c.is_muted }));
      setError('后端接口尚未就绪，操作未保存');
    }
  };

  const createFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    setError('');
    try {
      await api('/api/folders', { method: 'POST', body: JSON.stringify({ name }) });
      setNewFolderName('');
      setShowNewFolder(false);
      setMsg(`文件夹「${name}」已创建`);
      loadFolders();
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建文件夹失败（后端接口尚未就绪）');
    }
  };

  const moveToFolder = async (c: ConvItem, f: FolderRow) => {
    setError('');
    setMenuFor(null);
    try {
      const ids = Array.from(new Set([...(f.conversation_ids || []), c.id]));
      await api('/api/folders', { method: 'PUT', body: JSON.stringify({ folder_id: f.id, conversation_ids: ids }) });
      setMsg(`已把「${convName(c)}」移入文件夹「${f.name}」`);
      loadFolders();
    } catch (e) {
      setError(e instanceof Error ? e.message : '移入文件夹失败');
    }
  };

  const removeFromFolder = async (c: ConvItem, f: FolderRow) => {
    setError('');
    setMenuFor(null);
    try {
      const ids = (f.conversation_ids || []).filter((id) => id !== c.id);
      await api('/api/folders', { method: 'PUT', body: JSON.stringify({ folder_id: f.id, conversation_ids: ids }) });
      setMsg(`已把「${convName(c)}」移出文件夹「${f.name}」`);
      loadFolders();
    } catch (e) {
      setError(e instanceof Error ? e.message : '移出文件夹失败');
    }
  };

  const renderItem = (c: ConvItem) => {
    const name = convName(c);
    const draft = drafts[c.id];
    const subs = channelSubs.get(c.id);
    const muted = isMuted(c);
    return (
      <div key={c.id} className={`relative border-b border-border hover:bg-bg2 ${c.id === activeId ? 'bg-bg2' : ''}`}>
        <Link href={`/chats/${c.id}`} className="flex items-center gap-3 px-4 py-3">
          <span
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-lg text-white"
            style={{ background: avatarColor(name) }}
          >
            {initials(name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-2">
              <span className="truncate text-[15px] font-semibold">
                {isPinned(c) && <span title="已置顶">📌 </span>}
                {c.type === 'channel' && <span title="频道">📣 </span>}
                {c.type === 'saved' && <span title="收藏消息">🔖 </span>}
                {name}
              </span>
              <span className="flex shrink-0 items-center gap-1 text-xs text-text3">
                {muted && <span title="已静音">🔇</span>}
                {c.last_message_at ? timeLabel(c.last_message_at) : ''}
              </span>
            </span>
            <span className="flex items-center justify-between gap-2">
              <span className="truncate text-sm text-text2">
                {draft ? (
                  <span className="text-danger">草稿：{draft}</span>
                ) : (
                  c.last_message_preview || '暂无消息'
                )}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {c.type === 'channel' && typeof subs === 'number' && (
                  <span className="text-xs text-text3" title="订阅数">👁 {subs}</span>
                )}
                {c.unread_count > 0 && (
                  <span
                    className={`flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold ${
                      muted ? 'bg-bg3 text-text2' : 'bg-brand text-on-brand'
                    }`}
                  >
                    {c.unread_count > 99 ? '99+' : c.unread_count}
                  </span>
                )}
              </span>
            </span>
          </span>
        </Link>
        <button
          onClick={() => setMenuFor(menuFor === c.id ? null : c.id)}
          className="absolute right-1 top-1 rounded-full px-1.5 py-0.5 text-xs text-text3 hover:bg-bg3"
          aria-label="会话操作"
        >
          ⋯
        </button>
        {menuFor === c.id && (
          <div className="absolute right-2 top-8 z-20 flex w-48 flex-col rounded-[10px] border border-border bg-bg p-1 text-sm shadow-lg">
            <button className="rounded-lg px-3 py-1.5 text-left hover:bg-bg3" onClick={() => toggleFlag(c, 'pin')}>
              {isPinned(c) ? '取消置顶' : '置顶会话'}
            </button>
            <button className="rounded-lg px-3 py-1.5 text-left hover:bg-bg3" onClick={() => toggleFlag(c, 'mute')}>
              {muted ? '取消静音' : '静音通知'}
            </button>
            <button className="rounded-lg px-3 py-1.5 text-left hover:bg-bg3" onClick={() => toggleFlag(c, 'archive')}>
              {isArchived(c) ? '取消归档' : '归档会话'}
            </button>
            {selectedFolderRow && !SIMPLIFIED && (
              <button className="rounded-lg px-3 py-1.5 text-left hover:bg-bg3" onClick={() => removeFromFolder(c, selectedFolderRow)}>
                从「{selectedFolderRow.name}」移出
              </button>
            )}
            {!SIMPLIFIED && (folders || []).length > 0 && (
              <>
                <div className="mx-2 mt-1 border-t border-border pt-1 text-xs text-text3">移入文件夹</div>
                {(folders || []).map((f) => (
                  <button key={f.id} className="rounded-lg px-3 py-1.5 text-left hover:bg-bg3" onClick={() => moveToFolder(c, f)}>
                    {f.icon || '📁'} {f.name}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  const pickFolder = (key: string) => {
    setFolder(key);
    setShowArchived(false);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-border p-3">
        <div className="flex gap-2">
          <input
            placeholder={SIMPLIFIED ? '🔍 搜索聊天、消息、联系人' : '🔍 搜索聊天、消息、联系人、频道'}
            className="min-w-0 flex-1 rounded-full bg-bg3 px-4 py-2 text-sm outline-none"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                window.location.href = `/chats/search?q=${encodeURIComponent((e.target as HTMLInputElement).value)}`;
              }
            }}
          />
          <div className="relative shrink-0">
            <button
              onClick={() => setShowNewMenu((v) => !v)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-brand text-lg text-on-brand"
              title="新建"
              aria-label="新建"
            >
              ✎
            </button>
            {showNewMenu && (
              <div className="absolute right-0 top-10 z-20 flex w-44 flex-col rounded-[10px] border border-border bg-bg p-1 text-sm shadow-lg">
                <Link href="/contacts" className="rounded-lg px-3 py-2 hover:bg-bg3">✉️ 新建消息</Link>
                {!SIMPLIFIED && <Link href="/chats/channels/new" className="rounded-lg px-3 py-2 hover:bg-bg3">📣 新建频道</Link>}
                {!SIMPLIFIED && <Link href="/chats/groups/new" className="rounded-lg px-3 py-2 hover:bg-bg3">👥 新建群组</Link>}
              </div>
            )}
          </div>
        </div>
        <div className="mt-2 flex gap-1.5 overflow-x-auto text-xs">
          {PRESETS.map((f) => (
            <button
              key={f.key}
              onClick={() => pickFolder(f.key)}
              className={`shrink-0 rounded-full px-3 py-1 ${
                folder === f.key && !showArchived ? 'bg-brand font-semibold text-on-brand' : 'bg-bg3 text-text2'
              }`}
            >
              {f.label}
              {f.key === 'unread' && unreadTotal > 0 ? ` ${unreadTotal}` : ''}
            </button>
          ))}
          {!SIMPLIFIED && (folders || []).map((f) => (
            <button
              key={f.id}
              onClick={() => pickFolder(`folder:${f.id}`)}
              title={`文件夹：只显示该文件夹的会话（${f.conversation_ids.length} 个）`}
              className={`shrink-0 rounded-full px-3 py-1 ${
                folder === `folder:${f.id}` && !showArchived ? 'bg-brand font-semibold text-on-brand' : 'bg-bg3 text-text2'
              }`}
            >
              {f.icon || '📁'} {f.name} {f.conversation_ids.length > 0 ? f.conversation_ids.length : ''}
            </button>
          ))}
          {!SIMPLIFIED && (
          <button
            onClick={() => setShowNewFolder((v) => !v)}
            className="shrink-0 rounded-full bg-bg3 px-3 py-1 text-text2"
            title="新建文件夹"
            aria-label="新建文件夹"
          >
            ＋ 文件夹
          </button>
          )}
        </div>
        {!SIMPLIFIED && showNewFolder && (
          <div className="mt-2 flex gap-2">
            <input
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && createFolder()}
              placeholder="文件夹名称（1–32 字）"
              className="min-w-0 flex-1 rounded-full bg-bg3 px-3 py-1.5 text-sm outline-none"
            />
            <button onClick={createFolder} className="shrink-0 rounded-full bg-brand px-3 py-1.5 text-sm font-semibold text-on-brand">创建</button>
          </div>
        )}
        <button
          onClick={() => setShowArchived((v) => !v)}
          className={`mt-2 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${
            showArchived ? 'bg-bg3 font-semibold' : 'text-text2 hover:bg-bg2'
          }`}
        >
          🗄️ 已归档 {archivedCount > 0 ? `(${archivedCount})` : ''}
          <span className="ml-auto text-xs text-text3">{showArchived ? '收起' : '查看'}</span>
        </button>
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        {msg && <p className="mt-2 text-xs text-success">{msg}</p>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {showArchived && archivedCount === 0 && (
          <p className="px-4 py-10 text-center text-sm text-text3">暂无已归档会话。归档后的会话会移出主列表，在此查看与恢复。</p>
        )}
        {!showArchived && !SIMPLIFIED && folder === 'channel' && channels === null && visible.pinned.length + visible.rest.length === 0 && (
          <p className="px-4 py-6 text-center text-sm text-text3">频道后端接口尚未就绪，暂无频道数据。</p>
        )}
        {visible.pinned.length > 0 && (
          <div className="border-b border-border bg-bg2 px-4 py-1 text-xs font-semibold text-text3">📌 置顶</div>
        )}
        {visible.pinned.map(renderItem)}
        {visible.rest.length === 0 && visible.pinned.length === 0 && !showArchived && (
          <div className="px-4 py-10 text-center text-sm text-text3">
            {folder === 'unread' ? '没有未读消息' : selectedFolderRow ? `文件夹「${selectedFolderRow.name}」中还没有会话` : '还没有会话'}
            <div className="mt-3">
              <Link href="/contacts" className="rounded-full bg-brand px-4 py-2 text-on-brand">添加好友 →</Link>
            </div>
          </div>
        )}
        {visible.rest.map(renderItem)}
      </div>
    </div>
  );
}
