'use client';
export const dynamic = "force-dynamic";

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api } from '@/lib/client';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [needVerify, setNeedVerify] = useState(false);
  const [code, setCode] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const data = await api<{ email_verification_required?: boolean }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      if (data.email_verification_required) {
        setNeedVerify(true);
        setError('');
      } else {
        router.replace('/chats');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await api('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ code }) });
      router.replace('/chats');
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败');
    } finally {
      setLoading(false);
    }
  };

  const fetchCode = async () => {
    try {
      const data = await api<{ mails: { codeOrToken: string; kind: string }[] }>('/api/mock-mail');
      const mail = data.mails.find((m) => m.kind === 'email_verification');
      if (mail) setCode(mail.codeOrToken);
      else setError('Mock 邮箱中暂无验证码');
    } catch {
      setError('读取 Mock 邮箱失败');
    }
  };

  return (
    <div className="mx-auto flex min-h-full max-w-sm flex-col justify-center px-6 py-16">
      <Link href="/" className="text-sm text-text2">← 返回首页</Link>
      <h1 className="mt-4 text-2xl font-bold">欢迎回来</h1>
      <p className="mt-1 text-sm text-text2">使用邮箱 + 密码登录 MESSENGER NEXT</p>
      <form onSubmit={submit} className="mt-6 flex flex-col gap-3">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="邮箱"
          className="rounded-xl bg-bg3 px-4 py-3 outline-none"
        />
        <input
          type="password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="密码"
          className="rounded-xl bg-bg3 px-4 py-3 outline-none"
        />
        {error && <p className="text-sm text-danger">{error}</p>}
        <button disabled={loading} className="rounded-full bg-brand py-3 font-semibold text-on-brand disabled:opacity-50">
          {loading ? '登录中…' : '登录 →'}
        </button>
      </form>
      {needVerify && (
        <form onSubmit={verify} className="mt-6 flex flex-col gap-3 rounded-2xl border border-border p-4">
          <p className="text-sm text-text2">该账号尚未验证邮箱。请输入 6 位验证码完成验证（验证码已写入本地 Mock 邮箱）。</p>
          <input required value={code} onChange={(e) => setCode(e.target.value)} placeholder="6 位邮箱验证码" maxLength={6} className="rounded-xl bg-bg3 px-4 py-3 tracking-widest outline-none" />
          <button disabled={loading} className="rounded-full bg-brand py-3 font-semibold text-on-brand disabled:opacity-50">
            {loading ? '验证中…' : '验证并进入 →'}
          </button>
          <button type="button" onClick={fetchCode} className="rounded-full bg-bg3 py-2 text-sm">
            从本地 Mock 邮箱读取验证码（演示）
          </button>
        </form>
      )}
      <div className="mt-4 flex justify-between text-sm">
        <Link href="/register" className="text-brand-text">还没有账号？免费注册</Link>
        <Link href="/reset" className="text-text2">忘记密码？</Link>
      </div>
    </div>
  );
}
