'use client';
export const dynamic = "force-dynamic";

import { useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/client';

export default function ResetPage() {
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [step, setStep] = useState(1);

  const request = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const data = await api<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setMsg(data.message);
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败');
    }
  };

  const reset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, new_password: password }),
      });
      setMsg('密码已重置，请重新登录（全部会话已被吊销）。');
      setStep(3);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置失败');
    }
  };

  const fetchToken = async () => {
    try {
      const data = await api<{ mails: { codeOrToken: string; kind: string }[] }>('/api/mock-mail');
      const mail = data.mails.find((m) => m.kind === 'password_reset');
      if (mail) setToken(mail.codeOrToken);
      else setError('Mock 邮箱中暂无重置 token');
    } catch {
      setError('读取 Mock 邮箱失败');
    }
  };

  return (
    <div className="mx-auto flex min-h-full max-w-sm flex-col justify-center px-6 py-16">
      <Link href="/login" className="text-sm text-text2">← 返回登录</Link>
      <h1 className="mt-4 text-2xl font-bold">重置密码</h1>
      <p className="mt-1 text-sm text-text2">重置链接 1 小时有效、一次性使用；重置后吊销全部会话。</p>
      {step === 1 && (
        <form onSubmit={request} className="mt-6 flex flex-col gap-3">
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="注册邮箱" className="rounded-xl bg-bg3 px-4 py-3 outline-none" />
          {error && <p className="text-sm text-danger">{error}</p>}
          <button className="rounded-full bg-brand py-3 font-semibold text-on-brand">发送重置邮件（本地 Mock）</button>
        </form>
      )}
      {step === 2 && (
        <form onSubmit={reset} className="mt-6 flex flex-col gap-3">
          {msg && <p className="rounded-xl bg-bg2 p-3 text-sm text-text2">{msg}</p>}
          <input required value={token} onChange={(e) => setToken(e.target.value)} placeholder="重置 token（见本地 Mock 邮箱）" className="rounded-xl bg-bg3 px-4 py-3 outline-none" />
          <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="新密码（≥10 位，含大小写+数字）" className="rounded-xl bg-bg3 px-4 py-3 outline-none" />
          {error && <p className="text-sm text-danger">{error}</p>}
          <button className="rounded-full bg-brand py-3 font-semibold text-on-brand">重置密码</button>
          <button type="button" onClick={fetchToken} className="rounded-full bg-bg3 py-2 text-sm">从本地 Mock 邮箱读取 token（演示）</button>
        </form>
      )}
      {step === 3 && (
        <div className="mt-6">
          <p className="rounded-xl bg-bg2 p-3 text-sm">{msg}</p>
          <Link href="/login" className="mt-4 inline-block rounded-full bg-brand px-6 py-3 font-semibold text-on-brand">去登录 →</Link>
        </div>
      )}
    </div>
  );
}
