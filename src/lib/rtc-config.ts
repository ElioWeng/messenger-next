// WebRTC ICE / RTC 配置 — 客户端安全纯常量模块（B0 修复，2026-11-13）。
//
// 本文件不得 import 任何服务端模块（./db、./calls、./chat、./channels、
// ./signaling 或任何含 Node 专属 API 的模块），也不得含 Node 专属 API，
// 否则会把 better-sqlite3（Node 原生模块）拖进浏览器包，导致
// `npm run build` 报 Can't resolve 'fs'（Phase 2 验收 B0）。
// 唯一允许的依赖：DOM lib 类型 RTCIceServer / RTCConfiguration。
//
// STUN / TURN（与原 src/lib/signaling.ts 一致，值未变）：
// - STUN: stun:stun.l.google.com:19302 — 公开 Google STUN，无账号、无密钥。
//   只揭示公网 IP:port，不中继媒体。
// - TURN: 无。本地未配置任何 TURN 中继；对称 NAT / 严格防火墙后的
//   两端可能无法接通，跨 NAT 接通未验证。
// - 媒体为 DTLS-SRTP 传输加密，不是端到端加密。
//
// 免费 TURN 路线核查（2026-11-13，本沙箱实测 8 组探针均未接通，
// 详见 FINAL_FIX_REPORT.md §媒体；此处只记录结论，不接线）：
// - Cloudflare Realtime TURN：官方定价首 1,000 GB/月免费（与 SFU 共用
//   额度），超出 $0.05/GB（developers.cloudflare.com/realtime/sfu/
//   platform/pricing/，2026-09-22 更新）。接线须建 Cloudflare 账户并
//   用 API 生成短期 TURN 凭据——建账户属云资源，本任务禁做，未接。
// - Open Relay Project（Metered）：官网称每月 20 GB 免费 TURN；
//   凭据须注册后经 REST API 获取（公开静态账号已停用，
//   staticauth 共享密钥方案本沙箱同样无 relay 候选）。未接。
// - 本沙箱的根本 blocker 不在 ICE 配置：同机双 pc 仅 host 候选回环
//   12 秒仍 connecting/checking（UDP 含回环被拦截）、Chromium 内
//   DNS 解析失败、TURN TCP/TLS 直连 IP 字面量亦无 relay 候选。
//   因此未把任何 TURN 凭据写进本文件：写了也验证不了，反而造成
//   “已接通”的假象。需在真实网络重测后再接线。
//
// 使用方：
// - 客户端：src/components/CallOverlay.tsx 直接 import 本模块。
// - 服务端：src/lib/signaling.ts 从本模块 re-export（单一定源），
//   tests/calls.test.ts 经 signaling.ICE_SERVERS / RTC_CONFIG 的
//   断言与 server.js 的 WS 信令行为均不变。

/** The only ICE servers configured. STUN only — no TURN (see header). */
export const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export const RTC_CONFIG: RTCConfiguration = { iceServers: ICE_SERVERS };
