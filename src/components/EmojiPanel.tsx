'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/client';

/* 贴纸 / Emoji 面板（U-13；Phase 2 接入真实贴纸包服务）：
   - Emoji：系统 Unicode 表情，点击插入输入框。
   - 贴纸：真实贴纸包（GET /api/stickers/packs；首发官方包「日常小贴」为
     本项目自绘原创 SVG，12 张，见 STICKERS_REPORT.md）；点击发送贴纸
     消息（onSendSticker），未接发送回调时退化为插入对应 emoji 字符。
     最近使用行存本机 localStorage（mn-recent-stickers），不上传服务端。
   - 贴纸包管理：面板内可安装 / 卸载贴纸包（POST/DELETE …/install）。
   - GIF：外接服务未申请 API Key，仅占位，不伪造结果。 */

const EMOJIS = [
  '😀', '😄', '😂', '🥹', '😊', '😍', '😘', '😎',
  '🤔', '😴', '😭', '😡', '🥳', '😇', '🙂', '😉',
  '👍', '👏', '🙏', '👋', '❤️', '🔥', '🎉', '✨',
  '😺', '🐶', '🌸', '☕', '🍕', '⚽', '🎵', '💡',
];

interface StickerItem {
  id: string;
  pack_id: string;
  file_key: string;
  url: string;
  emoji: string | null;
  sort_order: number;
}

interface StickerPackItem {
  id: string;
  title: string;
  short_name: string;
  is_official: boolean;
  installed: boolean;
  sticker_count: number;
  stickers: StickerItem[];
}

const RECENT_KEY = 'mn-recent-stickers';

function loadRecent(): StickerItem[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as StickerItem[];
    return Array.isArray(arr) ? arr.slice(0, 8) : [];
  } catch {
    return [];
  }
}

export default function EmojiPanel({
  onInsert,
  onClose,
  onSendSticker,
}: {
  onInsert: (text: string) => void;
  onClose: () => void;
  /** 发送贴纸消息（ChatWindow 接线后传入；见 BOTS_REPORT.md 集成说明）。未传时点贴纸只插入 emoji。 */
  onSendSticker?: (stickerId: string) => void;
}) {
  const [tab, setTab] = useState<'emoji' | 'sticker' | 'gif'>('emoji');
  const [packs, setPacks] = useState<StickerPackItem[] | null>(null);
  const [packsError, setPacksError] = useState('');
  const [recent, setRecent] = useState<StickerItem[]>([]);
  const [busyPack, setBusyPack] = useState('');

  useEffect(() => {
    if (tab !== 'sticker') return;
    setRecent(loadRecent());
    api<{ packs: StickerPackItem[] }>('/api/stickers/packs')
      .then((d) => {
        setPacks(Array.isArray(d.packs) ? d.packs : []);
        setPacksError('');
      })
      .catch((e) => {
        setPacks(null);
        setPacksError(e instanceof Error ? e.message : '贴纸包加载失败');
      });
  }, [tab]);

  const recordRecent = (s: StickerItem) => {
    setRecent((prev) => {
      const next = [s, ...prev.filter((x) => x.id !== s.id)].slice(0, 8);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        /* 存储不可用时静默跳过 */
      }
      return next;
    });
  };

  const pickSticker = (s: StickerItem) => {
    recordRecent(s);
    if (onSendSticker) onSendSticker(s.id);
    else onInsert(s.emoji ?? '😊');
  };

  const toggleInstall = async (p: StickerPackItem) => {
    setBusyPack(p.id);
    setPacksError('');
    try {
      if (p.installed) {
        await api(`/api/stickers/packs/${p.id}/install`, { method: 'DELETE' });
      } else {
        await api(`/api/stickers/packs/${p.id}/install`, { method: 'POST' });
      }
      const d = await api<{ packs: StickerPackItem[] }>('/api/stickers/packs');
      setPacks(Array.isArray(d.packs) ? d.packs : []);
    } catch (e) {
      setPacksError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusyPack('');
    }
  };

  const installedPacks = (packs ?? []).filter((p) => p.installed);

  return (
    <div className="mb-2 rounded-[10px] border border-border bg-bg p-3 shadow-lg">
      <div className="flex items-center gap-1 text-sm">
        <button onClick={() => setTab('emoji')} className={`rounded-full px-3 py-1 ${tab === 'emoji' ? 'bg-brand font-semibold text-on-brand' : 'bg-bg3'}`}>Emoji</button>
        <button onClick={() => setTab('sticker')} className={`rounded-full px-3 py-1 ${tab === 'sticker' ? 'bg-brand font-semibold text-on-brand' : 'bg-bg3'}`}>贴纸</button>
        <button onClick={() => setTab('gif')} className={`rounded-full px-3 py-1 ${tab === 'gif' ? 'bg-brand font-semibold text-on-brand' : 'bg-bg3'}`}>GIF</button>
        <button onClick={onClose} className="ml-auto rounded-full bg-bg3 px-2 py-1 text-text2">✕</button>
      </div>

      {tab === 'emoji' && (
        <div className="mt-3 grid grid-cols-8 gap-1">
          {EMOJIS.map((e) => (
            <button key={e} onClick={() => onInsert(e)} className="rounded-lg py-1 text-2xl hover:bg-bg3" aria-label={`插入表情 ${e}`}>
              {e}
            </button>
          ))}
        </div>
      )}

      {tab === 'sticker' && (
        <div>
          {packsError && <p className="mt-3 text-xs text-text2">贴纸包加载失败：{packsError}</p>}
          {packs === null && !packsError && <p className="mt-3 text-xs text-text3">贴纸包加载中…</p>}
          {recent.length > 0 && (
            <div className="mt-3">
              <p className="text-xs text-text3">最近使用</p>
              <div className="mt-1 flex gap-1">
                {recent.map((s) => (
                  <button key={s.id} onClick={() => pickSticker(s)} className="rounded-lg p-1 hover:bg-bg3" aria-label={`发送贴纸 ${s.emoji ?? ''}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.url} alt={s.emoji ?? '贴纸'} className="h-10 w-10" />
                  </button>
                ))}
              </div>
            </div>
          )}
          {installedPacks.map((p) => (
            <div key={p.id} className="mt-3">
              <p className="text-xs text-text3">
                {p.title}{p.is_official ? '（官方 · 原创 · 静态）' : ''} · {p.sticker_count} 张
              </p>
              <div className="mt-2 grid grid-cols-4 gap-2">
                {p.stickers.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => pickSticker(s)}
                    className="flex flex-col items-center rounded-[10px] border border-border bg-bg2 px-2 py-2 hover:border-brand"
                    aria-label={`发送贴纸 ${s.emoji ?? ''}`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.url} alt={s.emoji ?? '贴纸'} className="h-12 w-12" />
                    <span className="mt-1 text-xs text-text2">{s.emoji ?? ''}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          {packs !== null && installedPacks.length === 0 && (
            <p className="mt-3 text-xs text-text3">尚未安装任何贴纸包，请在下方安装「日常小贴」后使用。</p>
          )}
          <div className="mt-3 border-t border-border pt-2">
            <p className="text-xs text-text3">贴纸包管理</p>
            {(packs ?? []).map((p) => (
              <div key={p.id} className="mt-1 flex items-center gap-2 text-sm">
                <span className="flex-1 truncate">
                  {p.title}
                  <span className="ml-1 text-xs text-text3">@{p.short_name} · {p.sticker_count} 张{p.is_official ? ' · 官方' : ''}</span>
                </span>
                <button
                  onClick={() => toggleInstall(p)}
                  disabled={busyPack === p.id}
                  className="rounded-full bg-bg3 px-3 py-1 text-xs disabled:opacity-50"
                >
                  {p.installed ? '卸载' : '安装'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'gif' && (
        <div className="mt-3 rounded-[10px] bg-bg2 px-4 py-6 text-center text-sm text-text3">
          GIF 搜索尚未启用：外接服务（Tenor / GIPHY 二选一）须申请 API Key 并署名，
          未申请到 Key 前不显示任何结果。
        </div>
      )}
    </div>
  );
}
