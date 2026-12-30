<div align="center">
  <img src="logo.png" alt="火花计划 Spark Plan" width="96" height="96" style="border-radius: 22px;" />
  <h1>火花计划 · Spark Plan</h1>
  <p><strong>把喜欢的抖音视频，按自己的节奏慢慢递给重要的人。</strong></p>
  <p>
    支持纯 API 调度、多好友 24h 泳道排班、今日待发预选、慢递、互关自动已读与 AI 选片；<br/>
    提供桌面应用（macOS / Windows）、Docker 一键部署与手机端自适应控制台。
  </p>

  <p>
    <a href="https://github.com/xxcodev/relationship-stabilizer/releases"><img src="https://img.shields.io/github/v/release/xxcodev/relationship-stabilizer?style=flat-square&color=ff6b6b&label=Release" alt="Release" /></a>
    <a href="https://hub.docker.com/r/alonemanxiao/douyin-forwarder"><img src="https://img.shields.io/docker/v/alonemanxiao/douyin-forwarder?style=flat-square&color=2496ed&label=Docker%20Hub" alt="Docker Hub" /></a>
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933?style=flat-square" alt="Node.js >= 22.5" />
    <a href="LICENSE"><img src="https://img.shields.io/github/license/xxcodev/relationship-stabilizer?style=flat-square&color=5b8cff" alt="License" /></a>
  </p>
</div>

---

## 简介

**火花计划（`douyin-forwarder`）** 是一个数据默认落盘在本机 SQLite（可选 MySQL / PostgreSQL）的多账号抖音视频定时转发助手。

它以**纯 HTTP API 调度为主、受控浏览器（Playwright）兜底与续期为辅**：平时无需常驻打开浏览器窗口即可低开销完成选片、转发与已读；在需要扫码登录、刷新会话或处理人机验证时，可直接在桌面端或 Docker 网页内置的登录工作区（noVNC）中完成。

```
                      ┌─────────────────────────────┐
                      │  Web 控制台 (Vue 3 / 手机适配) │  http://127.0.0.1:9400
                      │  登录认证 · 泳道排班 · 待发预选 │
                      └──────────────┬──────────────┘
                                     │
                      ┌──────────────▼──────────────┐
                      │   scheduler + plan-videos   │  SQLite / MySQL / PostgreSQL
                      │   多账号调度 · 慢递 · 自动已读  │  (含 UID 持久化会话 api_sessions)
                      └──────┬───────────────┬──────┘
                纯 API 优先   │               │ 扫码 / 续期 / 兜底
              ┌──────────────▼──┐         ┌──▼───────────────┐
              │ 抖音 Web API     │         │ browser-server   │
              │ 选片 · 分享 · 已读│         │ Playwright/noVNC │
              └─────────────────┘         └──────────────────┘
```

## 核心特性

### 排班与待发工作台
- **多好友等量泳道排班**：每条排班规则按「条 / 人」为每位已开启投递的好友独立生成 24h 泳道点位，支持**错峰随机**或**同随机时刻同步**；支持拖拽圆点微调时间、悬停预览封面、双击放大任意时段，关闭好友自动清理对应待发泳道。
- **今日待发视频自动预选**：后台自动为当日槽位预选好视频，首页直接展示封面、标题、作者、赞评与原视频链接；支持单条秒换、锁定、清除及一键全部换一批，到点优先发送预选内容并在失效时自动回退现选。
- **慢递（临时长会话）**：首页一键开启，自定义时长、节奏、收件人与上限，按不短于「上一条视频时长 + 5 秒」的随机间隔持续分享；支持「顺便已读」、暂停冻结倒计时、重启不补发。
- **独立自动已读**：可多选好友按 10–60 分钟随机间隔或固定时段频率检查并标记已读，不依赖排班或慢递，账户暂停时仍可运行。

### 选片、好友与 AI 旁路
- **双模式选片与精细筛选**：支持「视频池分类搜索」（20+ 分类词池）与「抖音首页默认推荐」，可独立开关视频时效、点赞 / 评论 / 收藏 / 转发门槛与屏蔽词，30 天内已发视频自动去重。
- **好友以 UID 为稳定身份**：按抖音 `userid` 绑定收件人，每 6 小时自动同步互关 / 关注 / 粉丝列表并更新昵称，好友改名不影响发送。
- **AI 旁路增强（默认关闭）**：支持只读运维问答助手、自然语言生成配置草案、推荐源 AI 筛选与排序，以及支持 **0–100% 发散偏移量**调节的 AI 分类扩展；AI 异常时自动平滑回退规则逻辑。

### 纯 API 会话与多端部署
- **纯 API 优先 + 会话自动续期**：日常选片、转发、已读全走纯 HTTP，极低资源占用；后台定时检测并在到期前自动刷新会话。
- **按抖音 UID 持久化入库**：Cookie 与发送模板持久化到 `api_sessions` 表（支持 SQLite / MySQL / PostgreSQL，可选 `SESSION_ENCRYPTION_KEY` AES-256-GCM 加密），Docker 重建或迁移容器不丢登录态。
- **现代双端界面与登录保护**：Vue 3 + Tailwind CSS v4 构建，宽屏多栏流式布局 + 手机端顶 / 底导航栏与侧滑抽屉，内置浅 / 深色主题；配置 `DASH_PASSWORD` 后自动启用独立 `/login` 登录页（HttpOnly Cookie 会话，支持 7 天免登、防爆破限流并兼容 HTTP Basic Auth）。
- **多形态运行**：支持 Docker Compose（`linux/amd64` + `linux/arm64`）、Electron 桌面应用（macOS / Windows）及宿主机 CLI / 守护进程；支持多账号独立配置、可删光至 0 账户的空状态管理与自动日志 / 截图 / 备份运维。

---

## 快速开始

### 方式一：Docker 一键部署（推荐服务器 / NAS）

镜像内置 Chromium、Xvfb 与同源 noVNC，直接在网页端扫码登录与处理验证，支持 `linux/amd64` 与 `linux/arm64`。

1. 准备 `compose.yaml` 与 `.env`：

```dotenv
DASH_USERNAME=admin
DASH_PASSWORD=替换成自己的长密码
TZ=Asia/Shanghai
```

2. 拉取镜像并启动：

```bash
docker compose pull app
docker compose up -d --no-build
```

3. 浏览器打开 `http://<你的地址>:9400` 登录控制台，在「账户」页扫码添加抖音账号即可。

> 完整配置（外部 MySQL / PostgreSQL、会话加密、数据迁移与排查）见 [docs/docker.md](docs/docker.md)。

### 方式二：桌面应用（macOS / Windows）

从 [GitHub Releases](https://github.com/xxcodev/relationship-stabilizer/releases) 下载对应平台安装包（提供标准版与内置 Chromium 的免依赖版）：

- **macOS**：拖入「应用程序」后首次打开若提示「已损坏」，参见文末 [Gatekeeper 说明](#macos-首次打开提示已损坏)。
- **Windows**：直接运行安装程序或解压绿色版。

详细托盘、开机自启与数据目录说明见 [docs/app.md](docs/app.md)。

### 方式三：源码运行（Node.js CLI）

要求：**Node.js ≥ 22.5**（使用内置 `node:sqlite`，零原生编译依赖）、本机已安装 Chrome 或 Playwright Chromium。

```bash
git clone https://github.com/xxcodev/relationship-stabilizer.git
cd relationship-stabilizer
npm install
cp .env.example .env      # 可选，默认值即可运行

npm run doctor            # 环境自检：Node / SQLite / 数据目录 / 浏览器 / 端口
npm run init              # 初始化数据库和视频池，不创建默认账户
npm run verify            # 跨层冒烟测试（不触碰调度与浏览器）
npm run dashboard         # 启动控制台：http://127.0.0.1:9400
```

首次使用请在「账户」页添加自己的抖音账户。另开终端启动后台调度（或配置为系统守护进程，见 [docs/daemon.md](docs/daemon.md)）：

```bash
npm run schedule
```

常用纯 API 调试命令：

```bash
node src/index.js api:export            # 导出纯 API 会话
node src/index.js api:status            # 检查会话与推荐 feed 状态
node src/index.js api:feed              # 只读验证推荐 feed（不发送）
node src/index.js api:mode auto|browser [account]
```

---

## 目录结构

```text
web/                 Vue 3 + Tailwind CSS v4 + Vite 控制台与登录页源码
src/
  index.js           CLI 入口
  dashboard.js       Web 控制台服务器与静态资源分发
  routes/            按业务域拆分的 HTTP API 路由模块
  http-auth.js       登录页 Cookie 会话 + Basic Auth 鉴权与同源保护
  scheduler.js       多账号调度主循环
  burst.js           多好友泳道排班状态机
  plan-videos.js     今日待发视频后台自动预选与换片引擎
  slow-mail.js       慢递状态机
  api-session.js     纯 API 会话按 UID 持久化（数据库 + 本地缓存）
  api-export.js      浏览器导出会话与发送模板
  api-read.js        纯 HTTP 会话已读
  browser-server.js  Playwright 浏览器受控服务
  picker.js          视频选片与分享执行
  docker.js          Docker 容器入口（面板 + 调度 + 登录工作区）
  docker-web.js      Docker 鉴权与同源 noVNC 代理
  docker-login.js    网页端扫码登录与人工验证工作区
  db.js / repos.js   SQLite / MySQL / PostgreSQL 数据库抽象与 SQL 仓储
  ai/                AI 客户端、推荐源排序、分类扩展与只读运维助手
  maintenance.js     日志轮转、过期截图 / 事件清理与自动备份
  public/            前端构建产物（npm run web:build 输出目录）
app/                 Electron 桌面应用外壳（托盘 / 窗口 / 自动启动）
schema/              增量 SQL 迁移脚本（001–009）
test/                单元与集成测试（node --test）
docs/                Docker / 桌面端 / 守护进程 / 架构文档
```

---

## 环境变量

所有核心参数均可在控制台直接编辑并落库，也可通过 `.env` 覆盖：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DATA_DIR` | `data` | 数据、日志、会话与浏览器目录根路径 |
| `DB_FILE` | `data/app.db` | SQLite 数据库文件路径 |
| `DASH_HOST` / `DASH_PORT` | `127.0.0.1` / `9400` | 控制台监听地址与端口 |
| `DASH_TLS_CERT` / `DASH_TLS_KEY` | — | 可选，PEM 证书与私钥路径（同时配置即启用 HTTPS；支持相对项目根目录或绝对路径） |
| `DASH_TLS_CA` / `DASH_TLS_PASSPHRASE` | — | 可选，自定义 CA 证书链路径与加密私钥密码 |
| `DASH_USERNAME` | `admin` | 控制台登录用户名 |
| `DASH_PASSWORD` / `DASH_PASSWORD_FILE` | — | 控制台登录密码（设置即开启登录页与鉴权；Docker 模式必填） |
| `SESSION_ENCRYPTION_KEY` | — | 可选，启用后以 AES-256-GCM 加密入库的纯 API 会话 |
| `DB_DRIVER` / `DB_URL` / `DB_HOST` … | `sqlite` | 可选 `mysql` / `postgres`；面板 `data/database.json` 优先，环境变量覆盖 |
| `AI_ENABLED` / `AI_BASE_URL` / `AI_MODEL` / `AI_API_KEY` | 关闭 | 可选 AI 旁路配置；面板 `data/ai.json` 优先，环境变量覆盖 |
| `BROWSER_CHANNEL` | `chrome` | `chrome` 使用系统 Chrome，`chromium` 使用 Playwright 自带 |
| `BROWSER_EXECUTABLE` | — | 显式指定浏览器可执行文件路径 |
| `BROWSER_HEADLESS` | `false` | 无头模式开关（抖音对无头模式更敏感，默认关闭） |
| `BROWSER_POS` / `BROWSER_VISIBLE_POS` | `-20000,-20000` / `80,80` | 自动化窗口隐藏与前台位置 |
| `SHOTS_DIR` | `data/shots` | 发送与排查截图目录 |

---

## 常用命令

```bash
npm run dashboard       # 启动 Web 控制台
npm run schedule        # 前台启动后台调度
npm run web:dev         # 前端开发热重载（Vite）
npm run web:build       # 构建前端产物到 src/public
npm run app:dev         # 启动 Electron 桌面应用开发模式
npm run app:dist:mac    # 打包 macOS 桌面应用
npm run app:dist:win    # 打包 Windows 桌面应用
npm run status          # 查看当前账号、计划与今日已发
npm run doctor          # 环境自检
npm run verify          # 跨层冒烟验证
npm run backup          # 导出数据库快照到 data/backups/
npm run check           # 全量语法检查
npm test                # 运行单元与集成测试
```

多账号管理：

```bash
node src/index.js account list
node src/index.js account add work --port 9335 --friend 某人
node src/index.js account enable|disable|remove work
node src/index.js account move-profile work --to data/profile-work
```

---

## 数据模型

| 表 | 用途 |
|---|---|
| `accounts` | 账号元数据：标签、浏览器目录、调试端口、启用状态 |
| `settings` / `account_settings` | 全局默认配置与按账户独立配置（排班规则、慢递状态、屏蔽词、AI 与发送模式等） |
| `friends` | 每账户好友列表，以 `userid` 为稳定主键，定时按 UID 同步昵称 |
| `pools` / `account_pools` / `pool_hierarchy` | 视频分类池目录、层级结构与每账户启用状态 |
| `api_sessions` | 按抖音 UID 持久化的纯 API 会话（Cookie 与发送模板，可选加密） |
| `sends` | 发送历史（好友、分类、标题、作者、赞评、视频 ID 与截图） |
| `events` | 调度、预选、会话续期、验证码拦截与人工操作流水 |

---

## 已知限制

- 抖音网页端与私有接口可能随平台更新调整；触发人机验证或风控时程序会自动记录事件并停手，需人工在登录工作区或浏览器窗口完成验证。
- 浏览器兜底模式下部分搜索结果加载较慢（15–40 秒），建议开启纯 API 优先模式以获得更稳定体验。
- 「顺便已读」与「独立自动已读」依赖纯 API 会话；接口变更时失败仅记录事件，不影响视频发送主流程。
- 同一账号禁止多实例并发驱动（面板与调度内置端口 / 锁避让；从桌面端迁移至 Docker 时请先停止旧实例）。

---

## macOS 首次打开提示「已损坏」

这是 macOS Gatekeeper 对**未签名且从浏览器下载**应用的常见拦截，并非安装包损坏。将应用拖入「应用程序」后，在终端执行一次即可：

```bash
xattr -dr com.apple.quarantine "/Applications/火花计划.app"
```

执行后直接双击打开，数据与登录态不受影响；每次覆盖升级新版本后执行一次即可。

## 许可

本项目基于 [GPL-3.0](LICENSE) 开源协议发布。
