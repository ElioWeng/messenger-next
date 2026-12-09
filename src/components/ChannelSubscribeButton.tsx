'use client';

import { useState } from 'react';
import { api } from '@/lib/client';

/* 频道订阅 / 取消订阅按钮 + 订阅数显示（Phase 2 新增）。
   调 POST / DELETE /api/channels/[id]/subscribe（Phase 1B 已有接口，幂等）；
   频道主显示“频道主”（不可订阅自己），未订阅显示“订阅”，已订阅显示“取消订阅”。
   onChange 用于让父级列表在原地更新订阅数/状态（不整页重取，避免已退订频道
   立即从“我的频道”列表消失导致无法一键重新订阅）。 */
export default function ChannelSubscribeButton({
  channelId,
  initialSubscribed,
  isOwner,
  initialCount,
  onChange,
}: {
  channelId: string;
  initialSubscribed: boolean;
  isOwner: boolean;
  initialCount: number;
  onChange?: (subscribed: boolean, subscriberCount: number) => void;
}) {
  const [subscribed, setSubscribed] = useState(initialSubscribed);
  const [count, setCount] = useState(initialCount);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toggle = async () => {
    if (isOwner || busy) return;
    setBusy(true);
    setError('');
    try {
      if (subscribed) {
        const r = await api<{ subscribed: boolean; subscriber_count: number }>(
          `/api/channels/${channelId}/subscribe`,
          { method: 'DELETE' },
        );
        setSubscribed(false);
        setCount(r.subscriber_count);
        onChange?.(false, r.subscriber_count);
      } else {
        const r = await api<{ subscribed: boolean; subscriber_count: number }>(
          `/api/channels/${channelId}/subscribe`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        setSubscribed(true);
        setCount(r.subscriber_count);
        onChange?.(true, r.subscriber_count);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="flex shrink-0 flex-col items-end gap-0.5">
      <span className="flex items-center gap-2">
        <span className="text-xs text-text2">{count} 位订阅者</span>
        <button
          type="button"
          onClick={toggle}
          disabled={isOwner || busy}
          aria-label={isOwner ? '频道主' : subscribed ? '取消订阅' : '订阅频道'}
          className="rounded-full bg-brand px-3 py-1.5 text-sm font-semibold text-on-brand disabled:opacity-50"
        >
          {isOwner ? '频道主' : busy ? '处理中…' : subscribed ? '取消订阅' : '订阅'}
        </button>
      </span>
      {error && <span className="text-xs text-danger">{error}</span>}
    </span>
  );
}
