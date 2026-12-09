'use client';
export const dynamic = "force-dynamic";

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { fetchMe } from '@/lib/client';
import { ENCRYPTION_DISCLAIMER } from '@/lib/e2ee';

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    fetchMe().then((m) => {
      if (m) router.replace('/chats');
    });
  }, [router]);

  return (
    <div className="mx-auto flex min-h-full max-w-3xl flex-col items-center justify-center px-6 py-16 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-3xl bg-brand text-3xl font-bold text-on-brand">M</div>
      <h1 className="mt-6 text-3xl font-bold">MESSENGER NEXT</h1>
      <p className="mt-3 text-lg text-text2">与世界保持联系，简单、快速、私密。</p>
      <p className="mt-2 text-sm text-text3">
        简化版 · 仅保留一对一文字聊天 · {ENCRYPTION_DISCLAIMER}
      </p>
      <div className="mt-8 flex gap-3">
        <Link href="/register" className="rounded-full bg-brand px-6 py-3 font-semibold text-on-brand">
          免费注册 →
        </Link>
        <Link href="/login" className="rounded-full bg-bg3 px-6 py-3 font-semibold">
          登录
        </Link>
      </div>
      <div className="mt-10 grid w-full grid-cols-3 gap-3 text-left">
        {[
          ['💬', '极速消息', '实时送达、已读回执'],
          ['👥', '好友', '按 Messenger ID / 邮箱 / 昵称搜索、加好友'],
          ['🕘', '历史消息', '聊天记录可翻查、加载更早的消息'],
          ['👤', '个人资料', '昵称、简介、地区，随时修改'],
          ['✏️', '编辑与撤回', '编辑、撤回、引用、转发都在'],
          ['🔒', '隐私优先', '传输加密、登录会话 15 分钟过期'],
        ].map(([icon, title, desc]) => (
          <div key={title} className="rounded-[10px] border border-border bg-bg2 p-4">
            <div className="text-2xl">{icon}</div>
            <div className="mt-2 font-semibold">{title}</div>
            <div className="mt-1 text-sm text-text2">{desc}</div>
          </div>
        ))}
      </div>
      <p className="mt-10 text-xs text-text3">
        请注册新账号开始使用。
      </p>
    </div>
  );
}
