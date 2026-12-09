'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import { api } from '@/lib/client';

/* 新建群组页（Phase 2：基础群聊，≤200 人）。
   提交 POST /api/groups；成功后跳转到群会话 /chats/<conversation_id>，
   群消息复用现有 /api/conversations/[id]/messages。
   接口未就绪时如实报错，不伪造“创建成功”。 */

interface GroupRow {
  id: string;
  conversation_id?: string | null;
  title?: string | null;
  description?: string | null;
  member_count?: number | null;
}

export default function NewGroupPage() {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [slowMode, setSlowMode] = useState(0);
  const [joinApproval, setJoinApproval] = useState(false);
  const [groups, setGroups] = useState<GroupRow[] | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api<{ groups: GroupRow[] }>('/api/groups')
      .then((d) => setGroups(Array.isArray(d.groups) ? d.groups : []))
      .catch(() => setGroups(null));
  }, []);

  const create = async () => {
    setError('');
    setMsg('');
    if (!title.trim()) {
      setError('请填写群名称');
      return;
    }
    if (!Number.isInteger(slowMode) || slowMode < 0) {
      setError('慢速模式须为大于等于 0 的整数秒数');
      return;
    }
    setCreating(true);
    try {
      const data = await api<{ group?: GroupRow }>('/api/groups', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || undefined,
          slow_mode_seconds: slowMode,
          join_approval: joinApproval,
        }),
      });
      const convId = data.group?.conversation_id;
      setMsg(convId ? '群组已创建，正在打开…' : '群组已创建。');
      if (convId) window.location.href = `/chats/${convId}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败：群组后端接口尚未就绪');
    } finally {
      setCreating(false);
    }
  };

  return (
    <AppShell active="chats">
      <div className="mx-auto w-full max-w-xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">👥 新建群组</h1>
        <p className="mt-2 text-sm text-text2">
          基础群聊：最多 200 人（20 万人超级群不在本阶段范围）；群主、管理员、普通成员三级；
          群消息与 1v1 消息一样，支持文字、图片与文件。传输加密，端到端加密建设中。
        </p>

        <div className="mt-4 flex flex-col gap-3">
          <label className="text-sm">群名称（必填，1–64 字）
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="如：周末爬山小队" className="mt-1 w-full rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          <label className="text-sm">群简介（可选，最多 500 字）
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="这个群是做什么的？" className="mt-1 w-full rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          <label className="text-sm">慢速模式（秒，0 = 关闭；占位：本阶段只保存该值，不实际限流）
            <input type="number" min={0} value={slowMode} onChange={(e) => setSlowMode(Number(e.target.value))} className="mt-1 w-full rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={joinApproval} onChange={(e) => setJoinApproval(e.target.checked)} />
            入群需审批（占位：开启后凭邀请码加入只返回“待审批”，暂无审批队列）
          </label>
          {error && <p className="text-sm text-danger">{error}</p>}
          {msg && <p className="text-sm text-success">{msg}</p>}
          <button onClick={create} disabled={creating} className="rounded-full bg-brand py-3 font-semibold text-on-brand disabled:opacity-50">
            {creating ? '创建中…' : '创建群组'}
          </button>
        </div>

        <div className="mt-8">
          <h2 className="font-semibold">我的群组</h2>
          {groups === null && (
            <p className="mt-2 rounded-2xl border border-border px-4 py-3 text-sm text-text3">
              群组后端接口尚未就绪，暂无群组数据（列表为空态，非故障）。
            </p>
          )}
          {groups !== null && groups.length === 0 && (
            <p className="mt-2 text-sm text-text3">你还没有加入任何群组。</p>
          )}
          {(groups || []).map((g) => (
            <div key={g.id} className="mt-2 flex items-center gap-3 rounded-2xl border border-border px-4 py-3">
              <span className="text-2xl">👥</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{g.title || '群组'}</span>
                <span className="block truncate text-xs text-text3">
                  {typeof g.member_count === 'number' ? `${g.member_count} / 200 人` : '成员数待接口返回'}
                </span>
              </span>
              {g.conversation_id ? (
                <Link href={`/chats/${g.conversation_id}`} className="rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">打开</Link>
              ) : null}
            </div>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
