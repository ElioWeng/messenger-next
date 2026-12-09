'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import { api, timeLabel } from '@/lib/client';

/* 通话记录列表页（Phase 2）：GET /api/calls。
   只读展示：类型（语音/视频）、对方、状态、时长、时间；点一条回到
   对应会话。拨打入口不在本页——按 CALLS_REPORT.md 末尾集成说明，
   由协调员在 ChatWindow 头栏加拨打按钮后接线。 */

interface CallItem {
  id: string;
  conversation_id: string;
  caller_id: string;
  callee_id: string;
  type: 'audio' | 'video';
  status: string;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number;
  is_caller: boolean;
  peer_id: string | null;
  peer_name: string | null;
  created_at: string;
}

const STATUS_LABEL: Record<string, string> = {
  ringing: '振铃中',
  ongoing: '通话中',
  ended: '已结束',
  missed: '未接来电',
  declined: '已拒接',
};

function fmtDuration(sec: number): string {
  if (sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`;
}

export default function CallsPage() {
  const [calls, setCalls] = useState<CallItem[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api<{ calls: CallItem[] }>('/api/calls?limit=50')
      .then((d) => setCalls(d.calls))
      .catch((e) => setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <AppShell active="chats">
      <div className="mx-auto w-full max-w-2xl px-4 py-6">
        <h1 className="text-xl font-semibold">📞 通话记录</h1>
        <p className="mt-1 text-sm text-text2">
          1v1 语音 / 视频通话记录。媒体点对点直连，传输加密，端到端加密建设中。
        </p>
        {loading && <p className="mt-6 text-text3">加载中…</p>}
        {error && <p className="mt-6 text-danger">{error}</p>}
        {!loading && !error && calls.length === 0 && (
          <p className="mt-6 rounded-xl bg-bg2 px-4 py-8 text-center text-text3">
            还没有通话记录。在会话里拨打语音或视频电话后，这里会显示记录。
          </p>
        )}
        <ul className="mt-4 flex flex-col gap-2">
          {calls.map((c) => (
            <li key={c.id} className="rounded-xl bg-bg2 px-4 py-3">
              <Link href={`/chats/${c.conversation_id}`} className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-bg3 text-lg">
                  {c.type === 'video' ? '📹' : '📞'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">
                    {c.peer_name || '对方'} · {c.is_caller ? '去电' : '来电'} · {c.type === 'video' ? '视频' : '语音'}
                  </span>
                  <span className="block text-xs text-text3">
                    {timeLabel(c.created_at)} · {STATUS_LABEL[c.status] ?? c.status} · {fmtDuration(c.duration_seconds)}
                  </span>
                </span>
                <span className="shrink-0 text-text3">›</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </AppShell>
  );
}
