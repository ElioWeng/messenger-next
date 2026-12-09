'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { api } from '@/lib/client';

/* 频道统计页（Phase 2 新增，F-10 统计部分）。
   GET /api/channels/[id]/stats，仅频道管理员可见；非管理员返回 403，
   页面如实显示“仅频道管理员可见”，不伪造数据。
   口径见 src/lib/channels.ts getChannelStats（订阅数实时 COUNT、帖子总数为
   未撤回帖、帖均浏览、近 7 天趋势基于 channel_post_views.viewed_at 聚合）。 */

interface ChannelStats {
  channel_id: string;
  conversation_id: string;
  title: string;
  subscriber_count: number;
  post_count: number;
  total_views: number;
  avg_views_per_post: number;
  trend: { date: string; views: number }[];
  generated_at: string;
}

export default function ChannelStatsPage() {
  const params = useParams();
  const id = String(params.id || '');
  const [stats, setStats] = useState<ChannelStats | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    api<{ stats: ChannelStats }>(`/api/channels/${id}/stats`)
      .then((d) => setStats(d.stats))
      .catch((e) => {
        const err = e as Error & { status?: number };
        setStatus(err.status ?? null);
        setError(err.message || '加载失败');
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  return (
    <AppShell active="channels">
      <div className="mx-auto w-full max-w-xl flex-1 overflow-y-auto px-4 py-6">
        <h1 className="text-xl font-bold">📊 频道统计</h1>
        {loading && <p className="mt-4 text-sm text-text3">加载中…</p>}
        {!loading && !stats && (
          <div className="mt-4 rounded-2xl border border-border px-4 py-6">
            {status === 403 ? (
              <>
                <p className="font-semibold">仅频道管理员可见</p>
                <p className="mt-1 text-sm text-text2">
                  频道统计仅对频道管理员开放（403）。如果你是订阅者，请联系频道管理员查看。
                </p>
              </>
            ) : status === 404 ? (
              <p className="text-sm text-text2">频道不存在（404）。</p>
            ) : (
              <p className="text-sm text-danger">{error || '加载失败'}</p>
            )}
            <Link href="/chats/channels/new" className="mt-4 inline-block rounded-full bg-brand px-4 py-2 text-sm font-semibold text-on-brand">
              回到我的频道
            </Link>
          </div>
        )}
        {stats && (
          <>
            <p className="mt-2 text-sm text-text2">
              {stats.title} · 统计生成于 {new Date(stats.generated_at).toLocaleString()}
            </p>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-2xl border border-border px-4 py-3">
                <p className="text-xs text-text3">订阅数</p>
                <p className="mt-1 text-2xl font-bold">{stats.subscriber_count}</p>
              </div>
              <div className="rounded-2xl border border-border px-4 py-3">
                <p className="text-xs text-text3">帖子总数（未撤回）</p>
                <p className="mt-1 text-2xl font-bold">{stats.post_count}</p>
              </div>
              <div className="rounded-2xl border border-border px-4 py-3">
                <p className="text-xs text-text3">总浏览</p>
                <p className="mt-1 text-2xl font-bold">{stats.total_views}</p>
              </div>
              <div className="rounded-2xl border border-border px-4 py-3">
                <p className="text-xs text-text3">帖均浏览</p>
                <p className="mt-1 text-2xl font-bold">{stats.avg_views_per_post}</p>
              </div>
            </div>
            <h2 className="mt-6 font-semibold">近 7 天浏览趋势</h2>
            <p className="mt-1 text-xs text-text3">
              按每用户每帖最近一次浏览时间逐日聚合（去重表口径，见统计口径说明）。
            </p>
            <ul className="mt-2 rounded-2xl border border-border">
              {stats.trend.map((d) => (
                <li key={d.date} className="flex items-center justify-between border-b border-border px-4 py-2.5 text-sm last:border-0">
                  <span>{d.date}</span>
                  <span className="font-semibold">{d.views} 次浏览</span>
                </li>
              ))}
            </ul>
            <div className="mt-6 flex gap-2">
              <Link href={`/chats/${stats.conversation_id}`} className="rounded-full bg-brand px-4 py-2 text-sm font-semibold text-on-brand">
                打开频道
              </Link>
              <Link href="/chats/channels/new" className="rounded-full bg-bg3 px-4 py-2 text-sm">
                我的频道
              </Link>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
