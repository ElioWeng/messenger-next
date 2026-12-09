/* 帖子浏览数小字显示（Phase 2 新增，Telegram 式每帖浏览计数 UI）。
   仅展示：数字来自后端 serializeChannelPost 的 view_count（GET 帖子列表时
   按用户 + 24h 去重计数，作者本人不计）。用 text-text2（对比度达标），不用
   text-text3。挂接见 CHANNEL_STATS_REPORT.md 末尾集成说明。 */
export default function ChannelPostViews({
  viewCount,
  className,
}: {
  viewCount: number;
  className?: string;
}) {
  return (
    <span className={className ?? 'text-xs text-text2'} title="浏览次数（每用户 24 小时内只计 1 次）">
      👁 {viewCount} 次浏览
    </span>
  );
}
