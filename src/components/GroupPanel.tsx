'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/client';

/* GroupPanel — 群组面板（Phase 2；已挂进聊天窗口群组管理抽屉）。
   成员列表 / 管理员升降级 / 移除成员 / 邀请链接（生成·轮换·复制）/
   群设置（名称、简介、慢速模式占位、入群审批）/
   管理员审核（2026-11-13 fix）：禁言/解禁成员、删除群内任意消息入口
   在聊天窗口消息菜单、入群申请批准/驳回。
   全部操作走 /api/groups/*；非成员 403、非管理员操作 403 由后端返回，
   这里如实展示错误，不伪造成功态。
   群消息复用现有聊天窗口（/api/conversations/[id]/messages）。 */

interface GroupView {
  id: string;
  conversation_id: string;
  title: string;
  description: string | null;
  slow_mode_seconds: number;
  slow_mode_enforced: boolean;
  join_approval: boolean;
  member_count: number;
  max_members: number;
  my_role: string | null;
  is_member: boolean;
  is_admin: boolean;
  is_owner: boolean;
  invite_code: string | null;
  invite_link: string | null;
}

interface MemberView {
  user_id: string;
  display_name: string;
  username: string;
  public_id: string;
  role: string;
  granted_at: string;
  joined_at: string;
}

interface MuteView {
  user_id: string;
  display_name: string;
  username: string;
  muted_by: string | null;
  muted_at: string;
  muted_until: string | null;
}

interface JoinRequestView {
  id: string;
  user_id: string;
  display_name: string;
  username: string;
  status: string;
  created_at: string;
}

const ROLE_LABEL: Record<string, string> = { owner: '群主', admin: '管理员', member: '成员' };

export default function GroupPanel({ groupId }: { groupId: string }) {
  const [group, setGroup] = useState<GroupView | null>(null);
  const [members, setMembers] = useState<MemberView[]>([]);
  const [mutes, setMutes] = useState<MuteView[]>([]);
  const [requests, setRequests] = useState<JoinRequestView[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [slowMode, setSlowMode] = useState(0);
  const [joinApproval, setJoinApproval] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const g = await api<{ group: GroupView }>(`/api/groups/${groupId}`);
      setGroup(g.group);
      setTitle(g.group.title);
      setDescription(g.group.description ?? '');
      setSlowMode(g.group.slow_mode_seconds);
      setJoinApproval(g.group.join_approval);
      const m = await api<{ members: MemberView[] }>(`/api/groups/${groupId}/members`);
      setMembers(m.members);
      // 禁言列表与入群申请仅管理员可见；非管理员 403 时静默留空。
      if (g.group.is_admin) {
        const mu = await api<{ mutes: MuteView[] }>(`/api/groups/${groupId}/mutes`).catch(() => ({ mutes: [] as MuteView[] }));
        setMutes(mu.mutes);
        const rq = await api<{ requests: JoinRequestView[] }>(`/api/groups/${groupId}/join-requests`).catch(() => ({ requests: [] as JoinRequestView[] }));
        setRequests(rq.requests);
      } else {
        setMutes([]);
        setRequests([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载群组失败');
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    setError('');
    setMsg('');
    try {
      await fn();
      setMsg(okMsg);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    }
  };

  const setRole = (userId: string, role: 'admin' | 'member') =>
    act(
      () => api(`/api/groups/${groupId}/roles`, { method: 'POST', body: JSON.stringify({ user_id: userId, role }) }),
      role === 'admin' ? '已设为管理员' : '已降为普通成员',
    );

  const removeMember = (userId: string, name: string) =>
    act(
      () => api(`/api/groups/${groupId}/members`, { method: 'DELETE', body: JSON.stringify({ user_id: userId }) }),
      `已移除 ${name}`,
    );

  const muteMember = (userId: string, name: string, durationSeconds: number | null) =>
    act(
      () =>
        api(`/api/groups/${groupId}/mutes`, {
          method: 'POST',
          body: JSON.stringify({ user_id: userId, duration_seconds: durationSeconds }),
        }),
      durationSeconds ? `已禁言 ${name} 1 小时` : `已禁言 ${name}`,
    );

  const unmuteMember = (userId: string, name: string) =>
    act(
      () => api(`/api/groups/${groupId}/mutes`, { method: 'DELETE', body: JSON.stringify({ user_id: userId }) }),
      `已解禁 ${name}`,
    );

  const decideRequest = (requestId: string, action: 'approve' | 'reject', name: string) =>
    act(
      () =>
        api(`/api/groups/${groupId}/join-requests`, {
          method: 'POST',
          body: JSON.stringify({ request_id: requestId, action }),
        }),
      action === 'approve' ? `已批准 ${name} 入群` : `已驳回 ${name} 的入群申请`,
    );

  const isMuted = (userId: string) => mutes.some((x) => x.user_id === userId);

  const rotateInvite = async () => {
    setError('');
    setMsg('');
    setRotating(true);
    try {
      const r = await api<{ invite_code: string; invite_link: string }>(`/api/groups/${groupId}/invite`, { method: 'POST' });
      setMsg(`新邀请链接已生成，旧链接已失效：${r.invite_link}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '生成邀请链接失败');
    } finally {
      setRotating(false);
    }
  };

  const saveSettings = async () => {
    setError('');
    setMsg('');
    if (!title.trim()) {
      setError('请填写群名称');
      return;
    }
    setSaving(true);
    try {
      await api(`/api/groups/${groupId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || null,
          slow_mode_seconds: slowMode,
          join_approval: joinApproval,
        }),
      });
      setMsg('群设置已保存');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="p-4 text-sm text-text3">群组加载中…</div>;
  if (!group) return <div className="p-4 text-sm text-danger">{error || '群组不存在或你不是成员'}</div>;

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <h2 className="text-lg font-bold">👥 {group.title}</h2>
        <p className="mt-1 text-sm text-text2">
          {group.description || '暂无群简介'} · {group.member_count} / {group.max_members} 人 · 我的角色：
          {ROLE_LABEL[group.my_role ?? ''] || '—'}
        </p>
        <p className="mt-1 text-xs text-text3">传输加密，端到端加密建设中</p>
        <Link href={`/chats/${group.conversation_id}`} className="mt-2 inline-block rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">
          打开群聊
        </Link>
      </div>

      {error && <p className="text-sm text-danger">{error}</p>}
      {msg && <p className="text-sm text-success">{msg}</p>}

      <section>
        <h3 className="font-semibold">邀请链接</h3>
        {group.invite_link ? (
          <p className="mt-1 break-all text-sm">
            {group.invite_link}
            <button
              className="ml-2 rounded-full bg-bg3 px-2 py-0.5 text-xs"
              onClick={() => navigator.clipboard?.writeText(`${window.location.origin}${group.invite_link}`).then(() => setMsg('邀请链接已复制')).catch(() => setError('复制失败，请手动复制'))}
            >
              复制
            </button>
          </p>
        ) : (
          <p className="mt-1 text-sm text-text3">尚未生成邀请链接。</p>
        )}
        {group.is_admin && (
          <button onClick={rotateInvite} disabled={rotating} className="mt-2 rounded-full bg-bg3 px-3 py-1.5 text-sm disabled:opacity-50">
            {rotating ? '生成中…' : group.invite_link ? '轮换邀请码（旧链接失效）' : '生成邀请链接'}
          </button>
        )}
      </section>

      <section>
        <h3 className="font-semibold">成员（{members.length}）</h3>
        <ul className="mt-2 flex flex-col gap-2">
          {members.map((m) => (
            <li key={m.user_id} className="flex items-center gap-3 rounded-2xl border border-border px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{m.display_name}</span>
                <span className="block truncate text-xs text-text3">
                  @{m.username} · {m.public_id} · {ROLE_LABEL[m.role] || m.role}
                  {isMuted(m.user_id) && <span className="ml-1 rounded-full bg-danger/10 px-1.5 py-0.5 text-danger">已禁言</span>}
                </span>
              </span>
              {group.is_owner && m.role === 'member' && (
                <button onClick={() => setRole(m.user_id, 'admin')} className="rounded-full bg-bg3 px-2 py-1 text-xs">设为管理员</button>
              )}
              {group.is_owner && m.role === 'admin' && (
                <button onClick={() => setRole(m.user_id, 'member')} className="rounded-full bg-bg3 px-2 py-1 text-xs">降为成员</button>
              )}
              {(group.is_owner || (group.is_admin && m.role === 'member')) && m.role !== 'owner' && (
                <button onClick={() => removeMember(m.user_id, m.display_name)} className="rounded-full bg-bg3 px-2 py-1 text-xs text-danger">移除</button>
              )}
              {group.is_admin && m.role !== 'owner' && !isMuted(m.user_id) && (
                <>
                  <button onClick={() => muteMember(m.user_id, m.display_name, null)} className="rounded-full bg-bg3 px-2 py-1 text-xs">禁言</button>
                  <button onClick={() => muteMember(m.user_id, m.display_name, 3600)} className="rounded-full bg-bg3 px-2 py-1 text-xs">禁言 1 小时</button>
                </>
              )}
              {group.is_admin && isMuted(m.user_id) && (
                <button onClick={() => unmuteMember(m.user_id, m.display_name)} className="rounded-full bg-bg3 px-2 py-1 text-xs">解禁</button>
              )}
            </li>
          ))}
        </ul>
        {!group.is_admin && <p className="mt-2 text-xs text-text3">仅群主 / 管理员可管理成员。</p>}
        <p className="mt-2 text-xs text-text3">被禁言的成员无法在群内发言（文字与贴纸均会被服务端拒绝）；禁言 1 小时到期自动解除，不设时长则一直禁言。管理员删除群消息请在聊天窗口点消息右下角 ⋯ 菜单。</p>
      </section>

      {group.is_admin && (
        <section>
          <h3 className="font-semibold">入群申请（{requests.filter((r) => r.status === 'pending').length} 待审批）</h3>
          {requests.filter((r) => r.status === 'pending').length === 0 ? (
            <p className="mt-1 text-sm text-text3">暂无待审批的入群申请。</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2">
              {requests.filter((r) => r.status === 'pending').map((r) => (
                <li key={r.id} className="flex items-center gap-3 rounded-2xl border border-border px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{r.display_name}</span>
                    <span className="block truncate text-xs text-text3">@{r.username} · 申请于 {new Date(r.created_at).toLocaleString('zh-CN')}</span>
                  </span>
                  <button onClick={() => decideRequest(r.id, 'approve', r.display_name)} className="rounded-full bg-brand px-2 py-1 text-xs text-on-brand">批准</button>
                  <button onClick={() => decideRequest(r.id, 'reject', r.display_name)} className="rounded-full bg-bg3 px-2 py-1 text-xs text-danger">驳回</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {group.is_admin && (
        <section>
          <h3 className="font-semibold">群设置</h3>
          <div className="mt-2 flex flex-col gap-3">
            <label className="text-sm">群名称
              <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
            </label>
            <label className="text-sm">群简介
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} className="mt-1 w-full rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
            </label>
            <label className="text-sm">慢速模式（秒，0 = 关闭；占位：本阶段只保存，不实际限流）
              <input type="number" min={0} value={slowMode} onChange={(e) => setSlowMode(Number(e.target.value))} className="mt-1 w-full rounded-[10px] bg-bg3 px-4 py-2.5 outline-none" />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={joinApproval} onChange={(e) => setJoinApproval(e.target.checked)} />
              入群需审批（开启后凭邀请码加入先进入待审批队列，管理员在本面板批准或驳回）
            </label>
            <button onClick={saveSettings} disabled={saving} className="rounded-full bg-brand py-2.5 font-semibold text-on-brand disabled:opacity-50">
              {saving ? '保存中…' : '保存设置'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
