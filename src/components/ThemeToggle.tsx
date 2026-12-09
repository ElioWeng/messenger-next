'use client';

import { useEffect, useState } from 'react';

export default function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    setDark(document.documentElement.classList.contains('dark'));
  }, []);
  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('mn-theme', next ? 'dark' : 'light');
  };
  return (
    <button
      onClick={toggle}
      aria-label={dark ? '切换到浅色主题' : '切换到深色主题'}
      title={dark ? '切换到浅色主题' : '切换到深色主题'}
      className="flex h-10 w-10 items-center justify-center rounded-full bg-bg3 text-lg hover:opacity-80"
    >
      {dark ? '☀️' : '🌙'}
    </button>
  );
}

export function setTheme(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark);
  localStorage.setItem('mn-theme', dark ? 'dark' : 'light');
}
