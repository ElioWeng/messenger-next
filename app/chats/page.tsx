'use client';
export const dynamic = "force-dynamic";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import ConversationList, { type ConvItem } from '@/components/ConversationList';
import { api, fetchMe, type Me } from '@/lib/client';

export default function ChatsPage() {
  const [convs, setConvs] = useState<ConvItem[]>([]);
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    fetchMe().then(setMe);
    const load = () =>
      api<{ conversations: ConvItem[] }>('/api/conversations').then((d) => setConvs(d.conversations)).catch(() => {});
    load();
    const iv = setInterval(load, 5000);
    return () => clearInterval(iv);
  }, []);

  return (
    <AppShell active="chats" list={<ConversationList convs={convs} />} mobileShow="list">
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="text-5xl">💬</div>
        <h2 className="mt-4 text-xl font-semibold">选择一个会话开始聊天</h2>
        <p className="mt-2 max-w-sm text-sm text-text2">
          {me ? `你好，${me.display_name}（${me.public_id}）。` : ''}从左侧列表打开会话，或去「联系人」页添加好友、去「频道」新建频道。
        </p>
        <div className="mt-4 flex gap-3">
          <Link href="/contacts" className="rounded-full bg-brand px-5 py-2.5 font-semibold text-on-brand">添加好友 →</Link>
          <Link href="/chats/channels/new" className="rounded-full bg-bg3 px-5 py-2.5 font-semibold">新建频道</Link>
        </div>
      </div>
    </AppShell>
  );
}
