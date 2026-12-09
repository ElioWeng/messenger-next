# MESSENGER NEXT — Phase 1A 本地核心通讯 MVP

本地开发版：Next.js 16（App Router）+ TypeScript + Tailwind CSS 4 + SQLite（better-sqlite3）+
本地 WebSocket 自研信令。**只做本地开发，绝不碰云服务**：不创建 Supabase / Cloudflare /
Redis / LiveKit 等真实资源，不部署公网，不开放真实用户注册，不产生费用。

> **传输加密，端到端加密建设中。** 本阶段不实现 E2EE（Phase 5 目标，见 `src/lib/e2ee.ts`）。

## 快速开始

```bash
cp .env.example .env.local   # 可选：默认值即可直接跑
npm install
npm run dev                  # http://localhost:3000（Next + WS /ws 同端口）
```

首次启动默认不再自动建演示账号（`SEED_DEMO=true` 才建，见 `scripts/seed.ts`）。请注册新账号开始使用。

## 功能

> 简化版（2026-12-09）：仅保留注册登录、用户搜索、加好友、一对一文字聊天、历史消息、个人资料、退出登录。图片/语音/视频/群聊/频道/Bot/贴纸/举报等功能代码与数据仍在，但入口已隐藏、写接口已拦截（见 `proxy.ts`），不要按下面旧功能列表理解为可用。

- **用户系统**：邮箱注册（6 位验证码，Mock 邮件进 `data/outbox/`）/ 登录 / 登出 /
  Access Token（15 分钟）+ Refresh Token（30 天轮换，盗用重用即吊销全部会话）/
  密码重置（一次性 token，1 小时，重置后吊销全部会话）/ Messenger ID（MN+8 位，30 天改一次）/
  个人资料（昵称/简介/地区）/ 会话管理
- **好友系统**：按 Messenger ID / 邮箱 / 昵称搜索、好友申请 / 接受 / 拒绝、好友列表、
  删除好友、拉黑、好友请求 30 天过期（查询时判定 + 每小时定时标记）
- **一对一聊天**（简化版仅保留文字）：实时文字、引用回复、转发、编辑（15 分钟内）、撤回（2 分钟内）、
  删除（仅自己）、消息搜索、已发送 / 已送达 / 已读三级回执、在线状态与输入状态（typing）；
  图片 / 文件 / 语音入口已隐藏、写接口已拦截
- **举报审核**（简化版已隐藏入口、写接口已拦截，代码与数据仍在）：举报 → 审核队列 → 驳回 / 临时隐藏 / 人工审核通过；
  不凭举报数量自动封禁；评分综合内容风险 + 账户历史 + 举报质量；每次处理写入 `audit_logs`
- **主题与 UI**：浅色默认 + 深色切换（localStorage 持久化）、桌面三栏 + 移动响应式、
  登录/注册、聊天列表、聊天窗口、联系人、个人资料、设置；导航仅保留消息 / 联系人 / 我的 / 设置
- **群组**：Phase 1A 只做数据模型 + 校验函数（上限 200 人），不做群聊 UI；简化版入口已隐藏

## 技术说明

- **数据库**：本地 SQLite（better-sqlite3，原生编译成功；见 `db/migrations/001_init_sqlite.sql`）。
  另同步提供 PostgreSQL 兼容迁移 `db/migrations/001_init_postgres.sql`（目标地区标注 SG，仅设计标注，未执行、未建真实库）。
  表/字段/索引与 Phase 0 的 20 表设计一致，裁剪到 Phase 1A 所需 14 表 + 2 辅助令牌表。
- **实时**：本地 WebSocket（`ws` 包，`server.js` 自定义服务器，`/ws`）。
  先入库后广播：消息先写 SQLite，再由 WS 服务端轮询已提交行推送（500ms）；typing / presence 直推。
  客户端另有 3 秒轮询兜底。
- **文件上传**：本地磁盘（`data/uploads/`），`StorageProvider` 接口抽象，预留未来 R2 替换；
  白名单 + 魔数校验；**未做服务端病毒扫描**（已在界面与报告中明示）。
- **邮件**：本地 Mock（`data/outbox/*.json` + `/api/mock-mail`），不接真实邮件服务。
- **密码**：bcrypt（cost 12）；令牌只存 SHA-256 哈希；日志不记消息明文、密码与令牌。

## 命令

| 命令 | 说明 |
|---|---|
| `npm run dev` | 本地开发服务器（Next + WS，端口 3000） |
| `npm run build` / `npm start` | 生产构建 / 启动 |
| `npm test` | Vitest 单元测试（规则 / 审核评分 / ID / 密码 / SQLite 集成） |
| `npm run test:e2e` | Playwright 端到端（登录 → 发消息 → 编辑 → 撤回 + 4 张截图） |
| `npx tsx scripts/seed.ts` | 手动重建种子数据 |

## 目录结构

```
app/                  页面（登录/注册/聊天/联系人/资料/设置/举报审核）
app/api/              Route Handlers（auth/users/friends/conversations/messages/upload/files/reports）
src/lib/              db（SQLite）/ auth / rules / chat / storage / mail / moderation / realtime / e2ee
db/migrations/        001_init_sqlite.sql / 001_init_postgres.sql（SG 标注）
scripts/seed.ts       演示种子数据
tests/                Vitest 单元 + SQLite 集成测试
e2e/                  Playwright 端到端 + screenshots/
```

## 已知限制（摘要，详见报告目录）

- 群聊 UI、音视频通话、频道/动态、TOTP 2FA、全文搜索（PG trigram）未实现
- 服务端病毒扫描、内容自动审核、离线推送未实现
- E2EE 未实现（Phase 5）
- 实时为单进程内存 WS + 500ms 轮询推送，不支持多实例横向扩展

报告目录：`~/workspace/your_files/messenger-next-phase1a/`
