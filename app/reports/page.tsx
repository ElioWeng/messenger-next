'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import { api } from '@/lib/client';

interface Report {
  id: string;
  reporter_id: string;
  reporter_name: string;
  target_type: string;
  target_id: string;
  reason: string;
  description: string | null;
  status: string;
  action: string | null;
  review_note: string | null;
  created_at: string;
}

const REASONS: Record<string, string> = {
  spam: '垃圾广告',
  harassment: '骚扰',
  violence: '暴力',
  pornography: '色情',
  fraud: '诈骗',
  illegal: '违法',
  other: '其他',
};

export default function ReportsPage() {
  const [reports, setReports] = useState<Report[]>([]);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const load = () => {
    api<{ reports: Report[] }>('/api/reports').then((d) => setReports(d.reports)).catch(() => {});
  };
  useEffect(load, []);

  const review = async (id: string, action: string) => {
    setError('');
    try {
      await api(`/api/reports/${id}/review`, { method: 'POST', body: JSON.stringify({ action }) });
      setMsg(`已处理：${action}`);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '处理失败');
    }
  };

  return (
    <AppShell active="reports">
      <div className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">举报审核队列</h1>
        <p className="mt-1 text-sm text-text2">
          人工审核：不会仅凭举报数量自动封禁；高风险可临时隐藏待人工复核；每次处理都会写入审计日志（audit_logs）。
          本地演示版中所有登录用户均可查看队列；正式版需管理员角色（Phase 2）。
        </p>
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
        {msg && <p className="mt-2 text-sm text-success">{msg}</p>}
        {reports.length === 0 && <p className="mt-4 text-sm text-text3">暂无举报。</p>}
        {reports.map((r) => (
          <div key={r.id} className="mt-3 rounded-2xl border border-border p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{REASONS[r.reason] || r.reason} · {r.target_type}</span>
              {/* 对比度（2026-11-13 fix，WCAG AA ≥4.5:1 实测）：
                  待审核 pill：accent #ff6b4a 在浅色 20% 底上仅 2.29:1，改深字 #9a3412 为 5.95:1；
                  深色 accent #ff8a66 在 20% 底上仅 3.8:1，改亮字 #ffc2a8 为 5.66:1；
                  复核中 pill：浅色 yellow-700 在 20% 黄底上 4.32:1，改 yellow-800 为 6.01:1，
                  深色 yellow-700 仅 2.54:1，改 yellow-400 为 8.15:1。 */}
              <span className={`rounded-full px-2 py-0.5 text-xs ${r.status === 'pending' ? 'bg-accent/20 text-[#9a3412] dark:text-[#ffc2a8]' : r.status === 'reviewing' ? 'bg-yellow-500/20 text-yellow-800 dark:text-yellow-400' : 'bg-bg3 text-text2'}`}>
                {r.status === 'pending' ? '待审核' : r.status === 'reviewing' ? '复核中（已临时隐藏）' : r.status === 'resolved' ? '已处理' : '已驳回'}
              </span>
            </div>
            <p className="mt-1 text-sm text-text2">举报人：{r.reporter_name} · {new Date(r.created_at).toLocaleString('zh-CN')}</p>
            {r.description && <p className="mt-1 text-sm">说明：{r.description}</p>}
            {r.action && <p className="mt-1 text-sm text-text2">处理动作：{r.action}{r.review_note ? ` · ${r.review_note}` : ''}</p>}
            {(r.status === 'pending' || r.status === 'reviewing') && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={() => review(r.id, 'dismiss')} className="rounded-full bg-bg3 px-3 py-1.5 text-sm">驳回</button>
                {/* 黄底固定 #eab308：白字仅 1.92:1 未达 WCAG AA；深字 #11181c 为 9.35:1。
                    不用 text-text1：深色主题下 text1 为浅色，在黄底上仅约 1.7:1。 */}
                <button onClick={() => review(r.id, 'hide_temporarily')} className="rounded-full bg-yellow-500 px-3 py-1.5 text-sm text-[#11181c]">临时隐藏并人工复核</button>
                <button onClick={() => review(r.id, 'approve_manual_review')} className="rounded-full bg-brand px-3 py-1.5 text-sm text-on-brand">人工审核通过（确认违规处理）</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </AppShell>
  );
}
