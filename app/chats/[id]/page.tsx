'use client';
export const dynamic = "force-dynamic";

import { use, useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import ChatWindow from '@/components/ChatWindow';
import ConversationList, { type ConvItem } from '@/components/ConversationList';
import { api, fetchMe, type Me } from '@/lib/client';

interface ChannelAccess {
  id: string;
  conversation_id: string;
  title: string;
  is_subscribed: boolean;
  is_owner: boolean;
}

function ChatPageInner({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const searchParams = useSearchParams();
  const highlightId = searchParams.get('highlight');
  const [convs, setConvs] = useState<ConvItem[]>([]);
  const [convsLoaded, setConvsLoaded] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const current = convs.find((c) => c.id === id);
  // D2：订阅者打开频道会话的准入。listMyChannels 只返回本人拥有或已订阅
  // 的频道（服务端已校验订阅关系），未订阅者不在其中 -> 无权查看，
  // 不挂载 ChatWindow、不拉取任何频道内容。
  const [channelAccess, setChannelAccess] = useState<ChannelAccess | null>(null);
  const [channelChecked, setChannelChecked] = useState(false);

  useEffect(() => {
    fetchMe().then(setMe);
    api<{ conversations: ConvItem[] }>('/api/conversations')
      .then((d) => setConvs(d.conversations))
      .catch(() => {})
      .finally(() => setConvsLoaded(true));
  }, []);

  useEffect(() => {
    if (!convsLoaded || current) return;
    api<{ channels: ChannelAccess[] }>('/api/channels')
      .then((d) => {
        const ch = (d.channels || []).find((c) => c.conversation_id === id);
        setChannelAccess(ch ?? null);
      })
      .catch(() => setChannelAccess(null))
      .finally(() => setChannelChecked(true));
  }, [convsLoaded, current, id]);

  const denied = convsLoaded && !current && channelChecked && !channelAccess;

  return (
    <AppShell active="chats" list={<ConversationList convs={convs} activeId={id} />} mobileShow="content">
      {current ? (
        <ChatWindow
          conversationId={id}
          peer={current.peer}
          me={me}
          initialUnread={current.unread_count}
          highlightId={highlightId}
          convType={current.type}
          title={current.title}
        />
      ) : channelAccess ? (
        <ChatWindow
          conversationId={id}
          peer={null}
          me={me}
          highlightId={highlightId}
          convType="channel"
          title={channelAccess.title}
          channelId={channelAccess.id}
          viaChannelSubscription
        />
      ) : denied ? (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-text3">
          <p className="font-semibold text-text1">无权查看该会话</p>
          <p className="text-sm">该频道需订阅后才能查看，请先在搜索页订阅。</p>
        </div>
      ) : (
        <div className="flex h-full items-center justify-center text-text3">加载会话中…</div>
      )}
    </AppShell>
  );
}

export default function ChatPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense>
      <ChatPageInner params={params} />
    </Suspense>
  );
}
