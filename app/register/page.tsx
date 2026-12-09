'use client';
export const dynamic = "force-dynamic";

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api } from '@/lib/client';

export default function RegisterPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const data = await api<{ user: { public_id: string } }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, username, password, display_name: displayName }),
      });
      setInfo(`注册成功！你的 Messenger ID 是 ${data.user.public_id}。邮箱验证码已写入本地 Mock 邮箱（data/outbox），请在下方输入 6 位验证码完成验证。`);
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册失败');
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
      if (mail) {
        setCode(mail.codeOrToken);
        setInfo('已从本地 Mock 邮箱读取最新验证码（演示便捷功能）。');
      } else setError('Mock 邮箱中暂无验证码');
    } catch {
      setError('读取 Mock 邮箱失败');
    }
  };

  return (
    <div className="mx-auto flex min-h-full max-w-sm flex-col justify-center px-6 py-16">
      <Link href="/" className="text-sm text-text2">← 返回首页</Link>
      <h1 className="mt-4 text-2xl font-bold">创建你的账号</h1>
      <p className="mt-1 text-sm text-text2">步骤 {step}/2 · 邮箱注册，密码至少 10 位（含大小写字母和数字）</p>
      {step === 1 && (
        <form onSubmit={submit} className="mt-6 flex flex-col gap-3">
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="邮箱" className="rounded-xl bg-bg3 px-4 py-3 outline-none" />
          <input required value={username} onChange={(e) => setUsername(e.target.value)} placeholder="用户名（3–32 位小写字母/数字/_/.）" className="rounded-xl bg-bg3 px-4 py-3 outline-none" />
          <input required value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="昵称（1–32 字）" className="rounded-xl bg-bg3 px-4 py-3 outline-none" />
          <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="密码（≥10 位，含大小写+数字）" className="rounded-xl bg-bg3 px-4 py-3 outline-none" />
          <input type="password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="确认密码" className="rounded-xl bg-bg3 px-4 py-3 outline-none" />
          {error && <p className="text-sm text-danger">{error}</p>}
          <button disabled={loading} className="rounded-full bg-brand py-3 font-semibold text-on-brand disabled:opacity-50">
            {loading ? '注册中…' : '下一步 →'}
          </button>
        </form>
      )}
      {step === 2 && (
        <form onSubmit={verify} className="mt-6 flex flex-col gap-3">
          {info && <p className="rounded-xl bg-bg2 p-3 text-sm text-text2">{info}</p>}
          <input required value={code} onChange={(e) => setCode(e.target.value)} placeholder="6 位邮箱验证码" maxLength={6} className="rounded-xl bg-bg3 px-4 py-3 tracking-widest outline-none" />
          {error && <p className="text-sm text-danger">{error}</p>}
          <button disabled={loading} className="rounded-full bg-brand py-3 font-semibold text-on-brand disabled:opacity-50">
            {loading ? '验证中…' : '验证并进入 →'}
          </button>
          <button type="button" onClick={fetchCode} className="rounded-full bg-bg3 py-2 text-sm">
            从本地 Mock 邮箱读取验证码（演示）
          </button>
        </form>
      )}
      <p className="mt-4 text-sm text-text2">
        已有账号？<Link href="/login" className="text-brand-text">登录</Link>
      </p>
    </div>
  );
}
