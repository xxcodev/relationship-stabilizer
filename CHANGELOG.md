# Changelog

## 0.32.44 — 2026-12-30

- 产品更名为「火花计划」，沿用原版火焰音符图标。桌面端升级时保留原有数据目录设置。
- 登录页改用简洁背景和可互动的烟花，账号与密码默认留空。首页集中展示今日进度、排班时刻和分类分布。
- 新安装只初始化视频池，首次使用时由用户添加自己的抖音账户。已有账户继续保留。
- 修复待发视频连续取自同一分类的问题。自动预选先轮换已启用分类，再复用各自的缓存。指定分类换片仍按所选分类查找。
- 视频卡片的发布日期按北京时间计算，避免跨时区部署时出现八小时偏差。测试环境不再读取开发机的登录配置。
- 处理超过大小限制的请求时丢弃剩余数据，让客户端稳定收到 413 响应。

## 0.32.43 — 2026-12-07

- **根治缺少 `conversation/create` 模板导致的跨好友建会话与自动已读失败**（`src/api-proto.js`、`src/api-sender.js`、`src/auto-read.js`、`src/api-session.js`、`src/index.js`、`src/mcp.js` 及单测）：
  - `src/api-proto.js` 新增 `synthesizeCreateBody()`，基于现有 `imapi` 请求外层信封（或内置 `mark-read-template.json` 外层信封）合成 `cmd=609` 1:1 建会话请求体，并让 `parseCreateResponse` 启用 `lenient` 容错解析。
  - `src/api-sender.js` 新增 `resolveSelfUid()` 与 `canCreateConversation()`；`createConversation()` 与 `sendContent()` 在 `session.createTemplate` 缺失时自动合成 `POST /v2/conversation/create` 请求，无需因缺少该模板重新扫码登录。
  - `src/auto-read.js`、`src/api-session.js`、`src/index.js` 与 `src/mcp.js` 同步改用 `canCreateConversation()` 能力判断，并在 MCP / CLI 诊断中输出 `canCreateConversation` 字段。

## 0.32.42 — 2026-12-07

- **修复缺少 `conversation/create` 模板时自动已读失败与会话刷新丢失模板**（`src/auto-read.js`、`src/api-export.js`、`src/browser-server.js`、`test/auto-read.test.js`、`test/api-export.test.js`）：
  - `src/auto-read.js` 在无缓存且缺少 `createTemplate` 时，优先通过 `apiProto.templateConversation(session.template.bodyB64)` 核对发送模板内嵌的 `0:1:<uid1>:<uid2>`，匹配目标好友 UID 后直接复用会话 ID 标记已读。
  - `src/api-export.js` 新增 `resolveCreateTemplate`，刷新会话若本次未触发 `/conversation/create` 且抖音 UID 一致，保留旧会话中的 `createTemplate` 不再覆写清空。
  - `src/browser-server.js` 放宽抓包匹配至 `POST imapi.douyin.com/v[12]/conversation/create` 并校验 `bodyB64`。
- **新增无状态 HTTP MCP 接口（`POST /mcp`）**（`src/mcp.js`、`src/dashboard.js`、`src/routes/api-session.js`、`.env.example`、`compose.yaml`、`test/mcp.test.js`）：
  - 默认关闭，通过 `.env` / 容器环境变量配置 `MCP_TOKEN` 即启用；支持 `Authorization: Bearer <MCP_TOKEN>` 并兼容面板 Basic Auth，拦截跨站 `Origin`，且不暴露 Cookie、原始模板或密钥。
  - 提供 10 个工具：`list_accounts`、`get_account_diagnostics`、`get_events`、`get_send_records`、`get_read_records`、`get_today_plan`、`run_doctor`（只读排查）及 `trigger_auto_read`、`refresh_api_session`、`set_account_enabled`（低风险运维，写入 `mcp-action` 审计事件）。

## 0.32.41 — 2026-12-06

- **修复周末中途刷新仍把新待发批次排进过去时段并与旧跳过球重叠的问题**（`src/burst.js`、`web/src/legacy-runtime.js`、`web/src/styles/legacy-base.css`、`src/public/`、`test/burst.test.js`）：
  - `weekendClusters` 新增 `minStartMin` 与 `avoidMins`，周末中途刷新/自愈时自动跳过或截断已过时段，只把剩余配额排在当前时间之后并避开已有触发点。
  - 周末 `refreshPendingPlan` 不再保留未发送（`sent = 0`）的 `skipped` 幽灵批次，`reconcileState` 对历史遗留的同泳道 30 分钟内重叠 `pending` + `skipped` 状态自动触发自愈清理。
  - 泳道前端对水平间距过近的点位自动上下错层排布，并降低 `skipped` 灰球层级，避免遮挡可操作点位。

## 0.32.40 — 2026-12-06

- **阻止 Chromium 弹出系统级 `Open xdg-open?` 外部协议对话框遮挡登录与自动刷新**（`Dockerfile`、`src/browser-server.js`、`test/picker.test.js`、`test/api-export.test.js`）：
  - 在 Docker 镜像中安装 Chromium 托管策略（`block-external-protocols.json`），通过 `URLBlocklist` + `URLAllowlist` 从浏览器底层拦截自定义外部协议（如 `douyin://`、`snssdk1128://`）同时保留所有标准 Web/WebSocket/内部协议。
  - 在 `src/browser-server.js` 注入 `externalProtocolGuardScript()`，跨平台静默拦截非标准协议的 `window.open`、`<a>` 点击与 `iframe.src`/`setAttribute`。
- **修复首页编辑排班 15 秒后被轮询重置回旧值**（`web/src/legacy-runtime.js`、`src/public/`）：
  - 为首页排班卡片（`#sec-plan`）增加独立的 `homeScheduleDirty` 与输入框焦点保护，避免 `loadHome()` 后台 15 秒轮询无条件重写表单 DOM 覆盖未保存修改。
- **修复周末随机集中时段泳道配额叠加滚雪球与多好友倍增**（`src/burst.js`、`test/burst.test.js`）：
  - `refreshPendingPlan` 在周末模式下按每条泳道剩余配额生成新批次，不再在已执行/进行中批次之上重复叠加整日配额。
  - `reconcileState` 为周末模式新增独立收敛逻辑：配置未变时直接保留现有泳道批次（不再因总数波动重随或按多好友倍增），并对已有超额 `pending` 重复批次自动自愈收敛回每日配额。

## 0.32.39 — 2026-12-06

- **修复 Docker 自动刷新会话时无法打开抖音分享面板的问题**（`src/docker.js`、`src/browser-server.js`、`src/api-export.js`、`test/api-export.test.js`、`test/picker.test.js`）：
  - 将 Docker Xvfb 虚拟屏幕扩大至 `1920x1080x24`，并在 Docker 模式下默认以 `0,0` 坐标启动浏览器窗口，避免 `DF_DEVICE_PROFILE=windows`（`1536x864`）等宽视口下推荐页右侧分享按钮超出 X11 屏幕边界导致悬停交互失效。
  - 加固 `openSharePanel`：悬停前先将指针移离按钮以保证重试重新触发 `mouseenter`、将悬停等待延长至 `2500ms` 避免慢渲染时补发 `click` 误关面板、补充基于按钮坐标的平滑移动兜底，并在失败详情中记录 `viewport`、`shareBox`、`hoverError`、`clickError`。
  - 新增 `POST /wheel` 接口并在 `driveShare` 重试切视频时先发送播放器滚轮再按 `ArrowDown`，避免焦点停在侧边栏时卡在同一条视频。

## 0.32.38 — 2026-12-03

- **修复 `src/host.js` 导出 `ping` 缺失导致 Docker 容器启动崩溃**（`src/host.js`、`test/https.test.js`）：
  - 恢复并统一 `ping(url, timeout)` 实现，使其同时支持 HTTP 与本地环回 HTTPS 探测，并补充单测验证。

## 0.32.37 — 2026-12-03

- **控制台支持通过 `.env` 配置证书启用 HTTPS 访问**（`src/env.js`、`src/dashboard.js`、`src/host.js`、`src/docker.js`、`Dockerfile`、`compose.yaml`、`app/main.js`、`test/https.test.js`）：
  - 新增 `DASH_TLS_CERT`、`DASH_TLS_KEY`（以及可选 `DASH_TLS_CA`、`DASH_TLS_PASSPHRASE`）环境变量配置，支持相对项目根目录或绝对路径的 PEM 证书文件；仅配置其一时立即报错，不静默回退明文 HTTP。
  - 启用 HTTPS 后控制台自动切换为 `https.createServer` 并为登录与 noVNC Cookie 自动附带 `Secure` 属性；同步适配宿主机 `Host` 就绪探测、Docker `HEALTHCHECK` 与 `compose.yaml` 透传，并保持 Electron 内嵌本地窗口与 `npm run verify` 不受影响。

## 0.32.36 — 2026-12-03

- **修复 Safari 打开登录页触发原生 HTTP Basic 认证弹窗**（`src/http-auth.js`、`test/http-auth.test.js`）：
  - `isPublicPath` 放行常见浏览器图标与元数据探测路径（`/apple-touch-icon*.png`、`/safari-pinned-tab.svg`、`/robots.txt`、`/manifest.json`、`/site.webmanifest`）。
  - 对浏览器发起的未认证请求返回 `401` 时省略 `WWW-Authenticate: Basic`，避免 Safari 后台探测或会话过期后的 `fetch` 触发原生弹窗，同时保持 `curl`/脚本等非浏览器客户端的 Basic Auth 兼容。
- **统一应用左上角与浏览器标签页图标**（`web/src/assets/app-icon.png`、`web/index.html`、`web/login.html`、`web/src/components/LoginView.vue`、`web/src/components/MobileChrome.vue`、`web/src/styles/legacy-base.css`）：
  - 将控制台侧边栏左上角、移动端侧滑抽屉、登录页品牌图标以及浏览器标签页 `favicon` / `apple-touch-icon` 统一替换为与应用图标一致的视觉资产。
- **全面更新 `README.md` 文档**：同步纯 API 调度、多好友泳道排班、今日待发视频自动预选、UID 会话持久化、Vue 3 双端控制台与 Docker 一键部署说明。

## 0.32.35 — 2026-12-03

- **修复开启/关闭或移除好友时前端报 `loadConfig is not defined`**（`web/src/legacy-runtime.js`）：
  - `toggleUnifiedSend` 与 `deleteUnifiedFriend` 改为调用实际存在的 `loadHomeScheduleConfig({ force: true })` 刷新排班配置与泳道计数。

## 0.32.34 — 2026-12-03

- **关闭好友后自动清理对应泳道与计数**（`src/burst.js`、`web/src/legacy-runtime.js`）：
  - `reconcileState` 与 `refreshPendingPlan` 在好友停用/移除后一并清理其当日泳道点位（已发历史保留在记录表），不再残留「未指定/自动」幽灵泳道。
  - 停用或删除好友后同步刷新配置与待发队列，并在当前筛选好友被关闭时自动回到「全部泳道」。
- **多好友泳道支持双击放大任意时段**（`web/src/legacy-runtime.js`、`web/src/styles/legacy-base.css`）：
  - 泳道缩放升级为任意区间视图：双击任意随机时段底带直接放大到该时段（前后留 15 分钟余量），双击空白轨放大附近 3 小时，再次双击返回全天 24h。
  - 悬停时段底带新增高亮与「双击放大」提示，放大后时间标尺自动细化到 15/30 分钟刻度。
- **AI 扩展视频分类新增发散偏移量与维度轮换**（`src/ai/pools.js`、`src/routes/pools.js`、`web/index.html`、`web/src/legacy-runtime.js`、`web/src/styles/legacy-base.css`）：
  - 分类弹窗「AI 扩展方向」栏新增 0–100% 偏移量滑块（本地持久化），动态调节采样温度（`0.35 → 1.25`）与语义发散提示，并结合多维切入角度随机轮换，解决重复扩展结果雷同的问题。

## 0.32.33 — 2026-12-03

- **会话过期自动生成提示与刷新联动**（`src/dashboard.js`、`src/routes/api-session.js`、`web/src/legacy-runtime.js`）：
  - 顶部「自动生成暂停」横幅在纯 API 会话过期时展示中文引导与「立即刷新会话」「前往账户页」快捷按钮。
  - Docker 及桌面端会话刷新、扫码登录或导入成功后自动触发补全今日待发视频。
- **修复旧版升级后泳道好友计数自愈对齐与时间轴防重叠**（`src/burst.js`、`src/plan-videos.js`、`web/src/legacy-runtime.js`、`web/src/styles/legacy-base.css`）：
  - 继承旧版未绑定泳道的点位时自动对齐未发槽位的好友归属，未手动改过收件人的泳道槽位始终归属当前泳道好友，消除升级后好友数量统计偏差。
  - 24h 多好友泳道密集圆点按间距自动稀疏展示静态时间标签（悬停/选中或放大时段时清晰展示），并同步更新首页顶栏副标题。

## 0.32.32 — 2026-12-03

- **排班按每位开启好友等量发送（多好友泳道模型）**（`src/burst.js`、`src/schedule.js`、`src/scheduler.js`、`src/dashboard.js`、`src/routes/config.js`、`src/routes/friends.js`）：
  - 配置的每条排班数量从“所有好友总计”改为“每位开启投递好友各自发送同样数量”，每位好友拥有独立泳道点位（`friend`/`friendUid`）。
  - 支持 `scheduleRandomMode`（默认 `independent` 各好友错峰随机，可选 `shared` 同随机时刻同步）；增删或开关投递好友时保留已发进度并自动对齐待发槽位；调度器新增同分钟连续泳道点位防误判 `late-start` 保护。
- **自动生成今日待发视频，无需手动点击**（`src/plan-videos.js`、`src/routes/plan-videos.js`、`src/scheduler.js`）：
  - 新增按账户单飞防重与 2 分钟失败冷却的后台自动预选引擎，在跨零点/启动/保存排班/调整今日计划/好友变更/进入首页待发队列时自动补全今日待发视频；手动「清除」的槽位标记 `manualCleared` 避免被自动回填。
- **首页顶栏吸顶 Tag 与排班泳道一体化工作台**（`web/index.html`、`web/src/legacy-runtime.js`、`web/src/styles/legacy-base.css`、`web/src/styles/responsive-modern.css`）：
  - 首页标签页（`01 总览与好友` / `02 排班与待发视频`）移入顶栏 `<header class="topbar">`，与配置页吸顶位置、样式、浅/深色主题及移动端适配保持统一。
  - 将排班规则（快捷预设、`条/人` 步进、固定/随机时段、多好友随机方式、折叠式节奏/周末随机/自动已读）、多好友 24h 交互泳道时间轴（拖圆点独立调时、悬停看封面、点击聚焦、放大/重随/加临时点）与待发视频队列整体整合进首页「02 排班与待发视频」；配置页精简为 `01 视频来源 / 02 AI / 03 数据库 / 04 高级与维护`。

## 0.32.31 — 2026-12-02

- **纯 API 会话（Cookie 与发送模板）按抖音 UID 持久化入库**（`schema/009_api_sessions.sql`、`src/external-schema.js`、`src/repos.js`、`src/api-session.js`、`src/docker-login.js`、`src/api-export.js`、`app/main.js`）：
  - 新增 `api_sessions` 表（SQLite / MySQL / PostgreSQL 自动建表，MySQL 采用 `MEDIUMTEXT`），以抖音 UID（`uid:<douyin_uid>`）作为主标识保存会话，同时保留本地 0600 缓存与自动迁移兼容，解决更新/重建容器或换机时丢失 Cookie 的问题。
  - 支持环境变量 `SESSION_ENCRYPTION_KEY` 开启 AES-256-GCM 加密落库；`/api/api-session` 新增返回 `douyinUid` 与 `storage`（`db`/`file`），删除账户时同步清理数据库会话。
- **容器重建与跨端浏览器恢复加固**（`src/browser-server.js`、`compose.yaml`、`docs/docker.md`）：
  - 启动浏览器前自动确保 profile 目录存在并清理残留 `SingletonLock`/`SingletonCookie`/`SingletonSocket`，避免容器重建后 `hostname` 变化锁死 Chromium；升级 Cookie 回灌逻辑，空 profile 或 `sessionid` 更新时自动同步数据库最新 Cookie。
  - `compose.yaml` 固定默认 `hostname` 并透传可选 `DB_*` 与 `SESSION_ENCRYPTION_KEY` 环境变量。

## 0.32.30 — 2026-12-02

- **Docker 镜像分层缓存优化**（`Dockerfile`）：
  - 将静态系统软件层（中文字体 / Xvfb / noVNC 等）前置并与仓库文件解耦；引入 `deps-manifest` 阶段归一化 `version` 并固定 `mtime`，使仅改业务代码或升版本号时不再击穿 `node_modules` 与 ~320MB 的 Playwright Chromium 缓存层。
  - 将末尾 `chmod -R a+rX` 收敛至应用代码文件，避免复写 `node_modules` 层；后续升级镜像时 NAS / Docker 仅需增量拉取 ~2–4MB 业务层，不再每次重下 ~500MB。

## 0.32.29 — 2026-12-02

- **手机端视觉与可用性全面优化**（`web/index.html`、`web/src/components/MobileChrome.vue`、`web/src/styles/responsive-modern.css`、`web/src/legacy-runtime.js`）：
  - **修复 AI 助手背景发黑**：iOS Safari / WebKit 不解码 VP9 WebM 透明通道时默认回退透明 PNG（带轻浮动效），并新增首帧 Canvas 透明探针兜底；移动端缩小挂件尺寸、气泡右对齐防裁切，打开聊天窗自动隐藏挂件避免遮挡发送按钮。
  - **修复「好友与自动已读」卡片留白过多**：重置列布局下 `.friends-hub-title` / `.friends-summary-left` 的 `flex-basis`，消除 320px 垂直空隙。
  - **修复配置页 Header 栏错位**：为 `#vue-mobile-chrome` 设置 `display: contents` 并引入 `--mobile-header-h`（含安全区），使顶栏与配置分区栏滚动时无缝吸顶；窄屏隐藏 `01–05` 编号前缀避免 Tab 截断，修正切换 Tab 滚动偏移。
  - **移动端整体打磨**：表单控件 16px 防 iOS 聚焦放大、窄屏时间轴刻度 6 小时间隔防重叠、压缩嵌套卡片留白、统一浅色模式顶/底栏及开关配色并增强触控热区。
- **修复退出登录后未停留在登录页的问题**（`src/http-auth.js`、`src/dashboard.js`、`web/src/components/LoginView.vue`、`web/src/components/MobileChrome.vue`、`web/src/components/AuthFooter.vue`）：
  - 退出登录时清除 `df_session` 并写入 `HttpOnly` 标记 Cookie `df_basic_logout=1`，屏蔽浏览器残留的 `Authorization: Basic` 缓存头直至重新登录，避免 `/login` 与 `/api/auth/me` 自动跳回首页，并为鉴权与跳转响应禁用缓存。

## 0.32.28 — 2026-12-02

- **「重新登录」与纯 API 会话管理迁移至「账户」页**（`web/index.html`、`web/src/legacy-runtime.js`、`web/src/components/DiagnosticsInspector.vue`）：
  - 将原「配置 → 05 高级与维护」中的纯 API 会话卡片（重新登录、刷新会话、到期前自动刷新开关、手动导入会话 JSON、会话详情）整体移至「账户」页，账户列表与首页/排查快捷跳转统一指向「账户」页；高级与维护仅保留发送高级参数。
- **修复 `<dialog>` 登录弹窗偏移左上角问题**（`web/src/styles/responsive-modern.css`）：
  - 为 `.login-dialog` / `dialog` 显式补全 `margin: auto; position: fixed; inset: 0;` 及背景毛玻璃遮罩，桌面端与手机端均严格居中显示。

## 0.32.27 — 2026-12-02

- **修复 Docker/纯 API 定时会话自动刷新失败**（`src/browser-server.js`、`src/api-export.js`、`src/docker-login.js`）：
  - Docker（Xvfb）环境下后台刷新不再移出屏幕或最小化窗口，避免 X11 挂起渲染与悬浮事件导致分享面板超时。
  - 放宽「推荐」Tab 定位范围并在落入 `/jingxuan` 网格页时自动点开视频卡片；`/openshare` 失败重试时自动按 `Esc` 关弹窗并按 `ArrowDown` 切换下一条视频，失败日志保留页面 URL 与截图名用于排查。
- **独立登录页面与 HttpOnly Cookie 会话认证**（`src/http-auth.js`、`src/dashboard.js`、`web/src/components/LoginView.vue`）：
  - 新增 `/login` 登录页面与 `/api/auth/{me,login,logout}` 接口，支持 7 天免登、密码显隐、防爆破限流、侧栏/抽屉退出登录，并保持 100% 向下兼容 HTTP Basic Auth。
- **Vue 3 + Tailwind CSS v4 + Vite 前端重构、宽屏流式布局与手机端全面适配**（`web/`、`vite.config.mjs`、`Dockerfile`）：
  - 取消高分辨率宽屏下 1440px/1100px 窄孤岛留白，首页与排查中心支持宽屏多栏与右侧粘性自动归因面板。
  - 手机端新增顶部吸顶栏、底部 5 Tab 导航栏（适配安全区）、左侧滑出抽屉（含账户切换、服务/慢递控制与退出登录）及排查详情 Bottom Sheet。

## 0.32.26 — 2026-12-01

- **首页新增「今日待发视频」预选与换片标签页**（`src/plan-videos.js`、`src/routes/plan-videos.js`、`src/scheduler.js`、`src/page.html`）：
  - 首页顶部新增 `总览与好友` / `今日待发视频` 切换，支持按接收好友胶囊快捷筛选及按好友昵称 / UID / 视频标题 / 作者 / 分类实时搜索。
  - 每个排班槽位提前展示封面缩略图（后端白名单安全代理）、时长、标题、作者、赞评、原视频链接与指定接收好友，支持单条「换一条」（15 分钟本地候选缓存秒换、淘汰 ID 当天不再重复）、「锁定」、「清除」以及「一键预选今日视频」「全部换一批」。
  - 调度器到点优先发送预选视频与指定好友，并在预选视频失效时自动回退现选兜底。
- **「立即发送一次」依次发送给所有已开启好友**（`src/dashboard.js`、`src/page.html`）：
  - 点击右上角「立即发送一次」时，按序给所有已开启投递的好友各发 1 条不重复视频，好友之间随机等待 3–7 秒防风控；按钮实时显示发送进度，遇到全局会话/验证码错误自动终止后续发送。

## 0.32.25 — 2026-12-01

- **数据库与备份健壮性加固**：
  - `backup.js` 与 `verify.js` 补齐 `pool_hierarchy` 表；`repos.deleteAccount()` 改用事务保证多表删除原子性。
  - `db-worker.js` 在结果超过 8MB 缓冲区时返回明确错误，避免静默截断 JSON。
  - `db-config.js` / `db.js` / `dashboard.js` 新增同驱动配置对比，修改主机、端口、库名、密码、SSL 或 SQLite 路径时准确提示需要重启。
- **通用面板鉴权与 HTTP 请求体加固**：
  - 抽离 `src/http-auth.js`，宿主机/非 Docker 部署只要设置 `DASH_PASSWORD` 或 `DASH_PASSWORD_FILE` 即自动开启 Basic Auth 与同源保护，监听非回环地址未设密码时输出安全警告。
  - 统一 `dashboard.js` 全部 POST 接口的 `readJsonBody()` 请求体解析，增加大小上限（413）与格式校验（400）；`docker-web.js` 关闭桌面子进程增加超时 `SIGKILL` 兜底。
- **自动运维与路由模块化**：
  - 新增 `src/maintenance.js` 并接入 `src/host.js`，支持日志大小轮转、过期截图与 `events` 清理、以及每日一次自动备份与快照保留。
  - 将 `src/dashboard.js` 路由按业务域拆分为 `src/routes/*` 9 个子模块。
- **CI 与自动构建完善**：
  - 新增 `npm run check` 全量语法检查，CI 改为运行全部单测；`docker.yml` 新增 `main` 分支自动构建、离线冒烟测试并发布版本标签与 `:latest` 多架构镜像。

## 0.32.24 — 2026-11-30

- **账户可以全部删除**（[repos.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/repos.js)、[dashboard.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/dashboard.js)、[page.html](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/page.html)、[scheduler.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/scheduler.js)、[docker-login.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/docker-login.js)）：
  - 去掉「至少保留一个账户」限制：最后一个账户也可以删除，仍会清理该账户的排班、好友、纯 API 会话与登录分区；删光后清空当前账户指针，不再留下悬空引用。
  - 删到 0 个账户时面板自动停在「账户」页空状态：「当前账户」卡片显示「还没有账户」，其余页面跳转回账户页并提示先添加账户。
  - 无账户期间的接口行为：`/api/accounts`、`/api/status`、账户管理与登录工作区接口正常响应（账户列表为空、`noAccount: true`），其他账户级接口统一返回 `409 no-account`，不再抛 500。
  - 从空状态重新扫码/手动添加的第一个账户会自动成为当前账户；已有当前账户时新增账户不会抢占面板。
  - 后台调度在没有任何账户时保持存活并每 5 秒重试，而不是启动即崩溃；Docker 登录工作区新增账户时同样会在无当前账户的情况下自动接管面板。
  - `npm run init` / 应用重启不再在「账户被主动删光」后自动重建 `A` 占位账户，空状态可以跨重启保留（全新数据库仍会自动建默认账户）。
  - [dashboard.test.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/test/dashboard.test.js) 新增「删到 0 个账户 → 空状态 → 重新添加后恢复」回归测试，[init.test.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/test/init.test.js) 覆盖初始化不再重建账户。

- **界面上方固定头毛玻璃效果修复**（[page.html](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/page.html)）：
  - 顶部 sticky 头改用半透明背景 + `backdrop-filter: blur(20px) saturate(1.35)`，滚动时内容在头部下方呈现真实毛玻璃模糊，而不是原来的接近不透明的实色条。
  - 深色/浅色主题分别使用 0.72 / 0.58 的背景透明度；不支持 `backdrop-filter` 的旧内核通过 `@supports` 回退为不透明背景，避免文字叠字。
- **配置项保存提速**（[repos.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/repos.js)、[dashboard.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/dashboard.js)、[schedule.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/schedule.js)、[page.html](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/page.html)）：
  - 新增 `setAccountSettings()` / `setAccountPoolsEnabled()` 批量 upsert：保存配置由逐条写 20+ 个设置项和每个视频池 2 条 SQL，改为各 1 条多行语句。
  - 新增 `listEffectiveAccountSettings()`：配置页、首页、账户列表一次读取全部账户设置（含全局默认回退），不再逐个 key 查询。
  - 保存接口直接复用刚写入的值生成响应、今日计划与返回配置，不再重复读配置；保存成功后前端复用接口返回的配置，省掉一次 `GET /api/config`。
  - 实测远程 MySQL（xcodev.cn）下 `GET /api/config` 的 SQL 语句从 29 条降到 8 条，`POST /api/config` 从约 100 条降到 13–14 条，配置保存的等待时间显著下降。
- **视频池子分类删除免确认 + 批量删除**（[page.html](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/page.html)、[dashboard.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/dashboard.js)、[repos.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/repos.js)）：
  - 子分类（无下属分类）点 × 直接删除，不再弹确认框；删除带子分类的父分类仍保留一次级联确认。
  - 视频分类选择面板新增「批量删除」：开启后每项出现删除勾选框，底部工具条显示已选数量，「删除选中」一次请求批量删除，纯子分类批量删除同样不弹确认。
  - `DELETE /api/pools` 支持 `names` 数组：父分类与其子分类同时选中时按级联只删一次，仍保留「至少保留一个视频分类」的最后分类保护。
  - 新增 [pool-delete.test.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/test/pool-delete.test.js)（批量、级联、最后分类保护），[dashboard.test.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/test/dashboard.test.js) 新增配置读写 SQL 往返数量回归断言。

## 0.32.23 — 2026-11-29

- 修复 Docker 会话刷新时的大整数抖音 UID 精度问题，并按所选账号刷新会话和更新提示。
- 账户与排查页面显示实际发送错误、发送账号、收件人和可用的 HTTP 状态码。
- GitHub Actions 验证 AMD64 和 ARM64 后，用版本号标签发布到 Docker Hub。

## 0.32.22 — 2026-11-28
- **排班执行时间点提前预览与局部放大拖拽微调**（[burst.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/burst.js)、[scheduler.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/scheduler.js)、[dashboard.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/dashboard.js)、[page.html](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/page.html)）：
  - 保存排班配置或打开「01 发送计划」时自动提前生成当日具体执行时间点（含随机时段、周末随机集中与单条预估明细），新增 `/api/today/plan` 支持重随（保留手动微调点）、临时加点、拆分为独立时刻、手动跳过/恢复与锁定应用；跨天后自动恢复长期排班规则。
  - 24 小时时间轴支持按住圆点拖动并**按光标锚点自动局部放大区间**（4×–8× 放大、零跳变、动态局部刻度、边缘自动平移、支持限制在原随机区间内与 5 分钟/1 分钟切换），首页时刻表芯片支持点击直达调整。
- **修复 MySQL 删除账户语法错误**（[repos.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/repos.js)）：`deleteAccount()` 清理 `settings` 表互关缓存时改用 `${keyCol()}` 转义保留字 `key`，解决 MySQL 下删除账户报 `near 'key = ?'` 的问题。
- **修复 MySQL 断线无法恢复问题**（[db-worker.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/db-worker.js)）：为 MySQL 连接启用 TCP KeepAlive、断线状态检测与非事务自动重连重试，避免空闲断连后持续报错 `Can't add new command when connection is in closed state`。
- **打通应用内扫码登录与纯 API 会话导出 Cookies**（[api-export.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/api-export.js)、[browser-server.js](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/src/browser-server.js)）：刷新/导出会话启动临时浏览器且 Chrome profile 未登录时自动注入已捕获的会话 Cookies，并保留已有推荐流 `feedUrl`。
- **新增 GitHub Actions 自动发布工作流**（[release.yml](file:///Users/xcodev/Code/JavaProject/xcodev/relationship-stabilizer/.github/workflows/release.yml)）：支持打 Tag 或手动触发自动打包双端安装包并发布至 GitHub Releases（包含 `dmg` + `zip`）。
- 补全对应单元测试及回归验证。

## 0.32.21 — 2026-11-27
- **视频池搜索无候选自动推荐流兜底**（[scheduler.js](file:///Users/xcodev/Code/Project/xcodev/douyin-forwarder/src/scheduler.js)）：当 `videoSource='pool'` 遍历已选分类均无满足条件或未发过的视频时，只要会话已捕获首页推荐流且失败源于候选耗尽/过滤，自动降级至推荐流 `collectFeedCandidates` 选片（标记为「默认推荐（兜底）」），并严格复用当前屏蔽词、互动指标阈值、时效上限、历史去重与 AI 排序，常规/自然分享两路均支持；若推荐请求本身临时失败则回退原候选异常继续窗口退避重试。
- **首页统一显示「下一次发送时间」**（[dashboard.js](file:///Users/xcodev/Code/Project/xcodev/douyin-forwarder/src/dashboard.js)、[page.html](file:///Users/xcodev/Code/Project/xcodev/douyin-forwarder/src/page.html)）：`/api/data` 新增统一字段 `nextSend` 并联动 `#homeNext`，无论当前处于**慢递**（运行中/暂停/准备中）、**排班**还是**周末随机**模式，均展示来源标签、目标时刻与实时倒计时。
- **周六日随机集中发送模式**（[burst.js](file:///Users/xcodev/Code/Project/xcodev/douyin-forwarder/src/burst.js)、[schedule.js](file:///Users/xcodev/Code/Project/xcodev/douyin-forwarder/src/schedule.js)、[page.html](file:///Users/xcodev/Code/Project/xcodev/douyin-forwarder/src/page.html)）：在 `01 发送计划` 新增「周六周日随机集中发送」开关（默认开启）；周末自动跳过工作日固定排班表，保持相同每日总条数，在日间到晚间随机挑选 1–4 个约 40 分钟的集中时段分批发出，并持久化当日已抽取的集中时段避免调度器重启或刷新跳变。
- 补全对应单元测试及 Playwright 界面/首页验证。

## 0.32.20 — 2026-11-27
- **「记录」页新增「已读记录」选项卡**：提供独立顶部标签切换（发送记录 / 已读记录），展示定时自动已读（`auto-read`）、发送后已读（`daily-read`）与慢递已读（`slow-read`）明细，支持总计/成功/失败/今日汇总、按来源/结果筛选、好友/会话搜索与分页。
- 后端新增 `repos.listReadEvents()` 与 `GET /api/read-records` 接口，避免高频率事件把已读记录挤出常规事件列表。
- Playwright UI 验证与全部单元测试通过。

## 0.32.19 — 2026-11-27
- **调度器选片与重试稳定性两层优化**（[scheduler.js](file:///Users/xcodev/Code/Project/xcodev/douyin-forwarder/src/scheduler.js)）：
  - **多分类自动轮换兜底**：视频池模式下每次发送在遇到无候选、去重耗尽、互动指标不达标或 AI 过滤为空时，自动按随机顺序切换其他已选分类（最多 6 个），不再因单个冷门分类搜空而报错失败。
  - **随机时段内退避重试**：随机窗口（`mode: 'random'`）内遇选片无候选等可恢复失败时，只要距窗口截止仍有余量，将在 2～5 分钟后退避重试（最多 3 轮），避免触发刚开始不久即整段 `aborted`。
- 补全对应单元测试，全部单元测试通过。

## 0.32.18 — 2026-11-27
- 修复 App 内置扫码登录窗口白屏与超时的根因：移除会在页面加载前阻塞并引起 `closed` 销毁异常的 `webContents.debugger` 调用，改用 Electron 原生 `session.webRequest` 监听推荐流与搜索请求，并异步触发 `loadURL` + 自动弹出抖音登录扫码框。
- 添加新账户（扫码添加 / 手动创建）后不再默认切换当前活跃账户，保留原账户作为面板当前账户。

## 0.32.17 — 2026-11-27
- **App 内置扫码添加账户（零外部浏览器依赖）**：在 Electron 主进程内置原生隔离登录窗口（`persist:dyf-*` 分区 + CDP 网络监听），在 App 内完成抖音扫码后自动识别昵称、捕获 Cookies 与推荐/搜索会话并保存，无需依赖外部 Chrome；托盘菜单「扫码登录…」同步切换至应用内登录窗口。
- **新增删除账户功能**：「账户」页每行新增「删除」按钮，后端提供 `DELETE /api/accounts`（保护最后一个账户不可删除，自动清理配置/好友/会话及登录分区并切换当前活跃账户）。
- Playwright UI 验证与全部单元测试通过。

## 0.32.16 — 2026-11-27
- 「账户」页顶部左右卡片（当前账户 / 添加账户）改为等高对齐排版（`align-items: stretch`），右侧「高级选项：手动创建」贴底对齐，消除右侧留白。

## 0.32.15 — 2026-11-27
- 「选择视频分类」弹窗新增「+ 新增大分类」功能：支持自定义大分类名称与抖音搜索词（默认启用并可配合 `✨` AI 扩展子分类），支持一键删除自定义大分类（内置基础分类受保护不可删除）。
- 新增 `POST /api/pools` 与 `DELETE /api/pools` 接口及对应单元测试与 Playwright 端到端验证。

## 0.32.14 — 2026-11-27
- 移除「发送计划」「视频来源」「高级与维护」内重复的内联「保存设置」按钮，统一通过底部浮栏「保存设置」保存未提交更改。

## 0.32.13 — 2026-11-27
- 配置选项卡全面优化（5 项易用性改进）：
  - 「视频来源」从「发送计划」迁移至「视频来源」选项卡，改名为「来源方式」，以卡片式单选切换视频池搜索与抖音默认推荐。
  - 「触发计划」新增 24h 可视化时间轴、固定/随机分段按钮、±步进器、冲突高亮；「发送节奏」新增偏快/均衡/保守预设芯片和实时摘要。
  - 「屏蔽词」重构为交互式芯片输入：支持逗号/换行批量粘贴、常见过滤一键添加/移除、Backspace 回退删除，以及计数与清空按钮。
  - 移除「纯 API 连接」选项卡，所有功能移入「高级与维护」（05）。
  - 数据库表单直接展开（移除折叠 `<details>`），SQLite / 外部数据库字段按驱动切换显隐；AI 选项卡连接设置默认展开，新增跳转「视频来源」快捷按钮。
- 时间轴图例按时间排序；配置未保存时 AI 悬浮按钮自动上移避免遮挡；选项卡切换滚入视口并使用即时滚动。
- Playwright 端到端交互验证（亮/暗/移动端）与全部 212 项单元测试通过。

## 0.32.12 — 2026-11-27
- 新增「选择视频分类」父子分类联动全选 / 取消全选逻辑：点击父分类复选框可一键全选或取消全选该组（含父分类与全部子分类）；子分类部分选中时父分类显示半选状态（`—`），再次点击父分类即可补全全选。
- 顶部批量操作按钮优化为「全选 / 取消全选」（筛选态为「全选当前 / 取消当前」），并根据当前勾选情况自动联动禁用状态。
- Playwright 交互验证与全部单元测试通过。

## 0.32.11 — 2026-11-27
- 重新设计「配置 → 02 视频来源 → 视频分类」UI：内联区域改为分组摘要胶囊卡片（显示全选/部分选中数与溢出统计），点击展开独立选择弹窗。
- 重构「选择视频分类」弹窗：统一搜索与 `全部 / 已选 / 未选` 分段筛选，支持 `全选当前 / 清空当前` 与 `展开分组 / 收起分组`；将 `AI 扩展方向` 提示栏融入工具栏并在未配置时提供「去开启 AI」快捷跳转。
- 优化分类列表信息密度：专题分组（含子分类）支持 `全选本组 / 取消本组` 与 4 列芯片网格（移动端 2 列），基础分类改为 4 列紧凑卡片网格；修复了搜索/填方向误触发未保存提示、放弃更改未还原分类勾选态及弹窗提示被遮挡的问题。
- 单元测试 214 项（212 通过、2 项外部数据库跳过）与 Playwright 桌面/移动端亮暗双主题交互验证均通过。

## 0.32.10 — 2026-11-27
- 修复「立即发送一次」点一次出现两条记录：手动发送现在强制单条视频，不再触发自然分享的 1–2 条批次；排班/慢递的自然分享保持不变。
- 手动发送仍没有 90 秒冷却；发送完成后可立即再点。想连排班的自然分享也改为单条，可在配置 → 02 视频来源关闭「自然分享」。
- 测试合计 210 项（208 通过、2 项浏览器 fixture 跳过）。

## 0.32.9 — 2026-11-27
- 修复「视频池分类」在推荐源模式下被整块隐藏：配置 → 02 视频来源现在始终显示视频分类，推荐源下加提示「分类只用于视频池，切换来源后生效」。
- 「立即发送一次」移除 90 秒手动发送冷却；发送完成后可以立即再次点击。移除浏览器窗口占用的前置拦截（纯 API 发送不再被实时画面窗口挡住）。
- 仍保留「已经有一条发送中」的互斥和慢递进行中的保护，避免重复发送或抢会话。
- 测试合计 210 项（208 通过、2 项浏览器 fixture 跳过）。

## 0.32.8 — 2026-11-27
- 独立自动已读支持多好友：首页卡片多选好友，每次到点标记所有已选好友的 1:1 会话。
- 检查时间改为「下一次时间点」调度：随机间隔默认 10–60 分钟（可调 1–720），每次在范围内随机取下一次检查时间；卡片显示下次检查时间。
- 新增可选「固定时段」：时段内按固定频率（默认每 15 分钟）检查；时段外可选随机或暂停到下个时段；支持跨天时段（如 22:00–06:00）。
- 旧的单好友/15 秒配置自动迁移为单好友 + 10–60 分钟随机；排班已读、慢递已读仍独立。
- 新增多好友、随机范围、固定时段/跨天窗口的单元测试；测试合计 210 项（208 通过、2 项浏览器 fixture 跳过）。

## 0.32.7 — 2026-11-27
- 新增独立「自动已读」：首页配置一位好友，纯 API 每 N 秒（10/15/30/60）标记该好友的 1:1 会话已读；不依赖排班或慢递，账户暂停也会运行。
- 好友发来消息后，好友端会显示「已读」；已用两个真实账号做对照验证：不调 API 12 秒保持未读，只调 API 后出现已读。
- 自动已读走独立的 scheduler 子进程定时器，使用会话的 conversation/create 模板缓存会话 ID；状态、最近请求、错误和「立即已读」在首页卡片展示。
- 与排班已读、慢递已读分开配置，互不影响；自动已读不读取、不存储消息内容。
- 新增自动已读单元/接口测试；测试合计 209 项（207 通过、2 项浏览器 fixture 跳过）。

## 0.32.6 — 2026-11-26
- 首页移除「快速发送（纯 API）」卡片、相关前端逻辑和后端 `POST /api/api-session/send`；顶部「立即发送一次」、排班和慢递不受影响。
- 配置页的「发送好友」整块移到首页：新增「发送好友」卡片，支持新增、启用/停用、删除，并继续作为排班和慢递的收件人来源。
- 新增首页「好友关系」卡片（从账户页移入）：互关 / 关注 / 粉丝 / 分析四个 tab，每行可「添加」为发送好友，支持搜索、同步和添加当前列表新好友。
- 配置页移除「03 发送好友」tab，其后编号顺延为 03 纯 API 连接 / 04 AI / 05 数据库 / 06 高级；账户页移除旧好友关系区块。
- 文档、首页截图和好友关系截图同步更新；测试合计 206 项（204 通过、2 项浏览器 fixture 跳过）。

## 0.32.5 — 2026-11-26
- 排班（日常计划）新增独立的「排班发送后自动已读」开关：配置 → 发送计划，默认开启。
- 每次排班纯 API 发送成功后，标记该次收件人的 1:1 会话已读；浏览器发送不生效；失败只记 `daily-read-fail`，不阻断排班。
- 自然分享/默认好友的发送结果补齐 conversationId / conversationShortId，排班已读可以定位到正确会话；只处理 `0:1:` 1:1 会话，不碰群聊。
- 慢递的「顺便已读」与本开关相互独立；测试合计 206 项（204 通过、2 项浏览器 fixture 跳过）。

## 0.32.4 — 2026-11-26
- 慢递面板收件人字段改为整行，完整显示「昵称 · UID · 纯 API」，不再被条数上限挤断。
- 面板布局最终为 680×570：时长/节奏并排，收件人整行，已读与互关提示并排，底部预估与操作；全局皮肤保持不变。
- 文档面板截图同步。

## 0.32.3 — 2026-11-26
- 只重做**慢递设置面板**，不动全局皮肤：改为 680px 两栏单屏，左侧时长/节奏，右侧收件人/已读，下方汇总预估；面板高度约 588px，原来的蓝白/深色主题保持不变。
- 收件人列表改为「已启用发送好友 + 全部互关」的并集，按「发送好友 / 互关（开始后加入发送好友）」分组展示所有互关好友。
- 选未加入的互关好友开始慢递时，只为这一位自动加入并启用发送好友，不会批量导入；面板下方会显示可选总数、发送好友数、互关数和自动加入数。
- 新增互关收件人的 dashboard 集成测试；测试合计 205 项（203 通过、2 项浏览器 fixture 跳过）。

## 0.32.2 — 2026-11-26
- 慢递入口提到顶部操作栏：常驻「开始慢递」按钮，不再需要滚到页面底部；进行中显示「慢递中」/「慢递已暂停」/「慢递准备中」，点击回看慢递状态卡，结束后变为「再来一次」。
- 首页慢递卡从今日进度卡下方移到页面最上方，改为紧凑横向状态条：月亮图标、标题/说明、右侧「未开始 / 已结束」状态与「设置」；卡片里的重复「开始慢递」按钮由顶部入口取代。
- 顶栏在约 1000px 宽窗口下自动收紧按钮内边距与间距，新增入口后仍保持一行；慢递卡在窄屏自动折行并隐藏图标。
- 深浅色主题补齐新按钮、状态 pill 和月亮图标配色；slow 卡仍然是纯状态展示，点击「设置」或顶部入口打开原选择面板。
- 文档首页截图与说明同步。

## 0.32.1 — 2026-11-26
- 慢递新增**纯 API 顺便已读**：面板里一个开关（默认开），只标记本次收件人的会话，不动其他聊天。
- 已读走网页版私信的 HTTP 接口 `POST https://imapi.douyin.com/v3/conversation/mark_read`，不需要浏览器、不需要 WebSocket；请求用纯 API 会话的 cookies，模板内置（已用两个真实登录账户验证）。
- 时序：每次发送成功后立即已读一次；会话期间每 45 秒再读一次，覆盖对方在两条视频之间发来的消息。已读只更新会话读位置，不读取、不存储消息内容。
- 已读失败只更新状态并记 `slow-read-fail`，不会中断慢递；成功事件 `slow-read` 每 10 分钟最多记一次。
- 纯 API 发送现在会返回/复用会话 ID（默认好友从发送模板解析），慢递据此定位到正确的 1:1 会话；浏览器发送模式无法取得会话 ID，开启已读时面板会要求切到纯 API。
- 新增 `src/api-read.js`、`src/mark-read-template.json`、`test/api-read.test.js`、调度器已读集成测试；测试合计 204 项（202 通过、2 项浏览器 fixture 跳过）。

## 0.32.0 — 2026-11-26
- 新增**慢递**（临时长会话）：首页 hero 下方一张卡，点「开始慢递」先打开选择面板，选时长（30 分 / 1 小时 / 2 小时 / 4 小时或自定义）、节奏（5–15 / 3–10 / 1–3 分钟或自定义秒数）、收件人和条数上限，确认后开始。
- 慢递首条立即发；之后每条间隔取 `max(随机(下限, 上限), 上一条视频时长 + 5 秒)`。到结束时间或达到上限自动收束；下一次落点超出窗口时提前收束。
- 慢递期间日常计划让路：窗口内会到点的触发点标记为 `skipped`（reason=`slow-mail`），首页时间线显示「让路」，窗口后的照常。慢递条数独立，不占今日计划的 sent/total。
- 慢递暂停时倒计时冻结、恢复后顺延；服务重启/电脑睡眠不补发（迟到超过 2 分钟重新抽间隔）；验证码 / 会话失效 / 好友删除立即 `blocked`；连续两轮候选发完 `exhausted`。
- 慢递期间手动发送、快速发送、重置今日计划返回 409；浏览器模式会在会话期间常驻，结束时关闭。
- 新增纯状态机 `src/slow-mail.js`、调度器 `runSlowMail` 和 `/api/slow`、`/api/slow/start`、`/api/slow/stop`；慢递状态存 `account_settings.slowMailState`，无新表/新列。
- 互关全量列表改为缓存关注 + 粉丝列表；MySQL 的 `settings` / `account_settings.value` 扩为 `MEDIUMTEXT`（旧库启动时自动 ALTER，失败忽略），SQLite / PostgreSQL 不受影响。
- 好友体系改为 **UID-first**：`friends.userid` 是稳定身份，昵称只做展示。浏览器 `/send` 优先按 `data-userid` 命中；传了 UID 但面板里找不到时不回退昵称，没有 UID 的旧好友才按昵称匹配；纯 API 用 `toUserId` 建会话；`apiSession.canSendToUid` 按 UID 判断会话可发。
- 好友添加/导入支持 UID：`/api/friends` 接受 `{name, userid}`，按 UID upsert；同一 UID 改名只更新昵称，不给昵称冲突的另一个人覆盖 UID；只有昵称的旧好友会在同步时补 UID。
- 快速发送改为按 UID 选择和发送：互关下拉以 UID 为键，接口接受 `{name, uid}` 数组，结果仍显示当前昵称。
- 互关列表升级：通过抖音 web API 同时读取关注（`following/list`）和粉丝（`follower/list`），按 UID 去重并计算互关；新增「互关 / 关注 / 粉丝 / 分析」四个 tab，分析页展示关注/粉丝/互关/互关率/关注未回关/粉丝未关注。
- 互关列表默认每 6 小时自动同步一次（dashboard 定时器，跳过发送中/慢递中；失败退避 1 小时）。同步按 UID 更新已有好友昵称，不会自动新增或启用好友。
- 首页「好友关系」缓存和快速发送缓存显示更新时间；卡片支持按昵称或 UID 搜索、单人添加和当前列表批量添加。
- 事件面板新增慢递、互关同步、让路等中文标题与摘要；新增慢递/互关/UID 测试：`slow-mail.test.js`、`scheduler-slow.test.js`、`dashboard-slow.test.js`、`friend-uid.test.js`。
- 文档更新 README、`docs/ui.md`、`docs/architecture.md` 和慢递计划；新增慢递面板、好友关系分类/分析截图。

## 0.31.3 — 2026-11-26
- 托盘图标改为严格按**当前 logo** 的暖色火焰轮廓提取，保留中间的音符镂空，不再把音符填实；与 app 图标的识别形状一致。
- 图标尺寸改为 20×20 / @2x，透明背景；macOS template 自动适配深浅菜单栏，仍然不显示文字。
- Windows/Linux 使用同轮廓的白色单色版本。

## 0.31.2 — 2026-11-26
- macOS 菜单栏托盘改为**无文字、单色 template 图标**：只显示火焰轮廓，不再显示「心动投递」文字。
- 新图标由 logo 的火焰轮廓提取，透明背景，不再出现白色方形底板；macOS 会自动适配深浅菜单栏颜色。
- 新增 `app/assets/trayTemplate.png` / `@2x`（macOS）和 `tray-light`（Windows/Linux）；托盘 tooltip 仍为「心动投递」，右键菜单文字不变。
- 修复托盘仍使用 1024px 无 alpha 的 `logo.png` 缩放到 18px 的问题。

## 0.31.1 — 2026-11-26
- 修复同一视频被重复发送：确认 15:45:09 与 15:48:50 两条记录是同一个 `video_id`（7712050788981329188）和同一个标题。
- 根因：选片在「所有候选都已发过」时会回退到已发列表重选；同时 AI 排序在过滤历史之前执行，AI 只保留了已发候选。
- 现在所有路径严格去重：
  - 选择器不再回退到已发候选，没有新候选时返回空；
  - AI 排序前先剔除已发送 ID 和标题；
  - 推荐 feed、自然分享、浏览器回退同样不会重发；
  - 候选耗尽时记录 `dedup-exhausted` 事件并中止/跳过该触发点，后续触发点照常。
- 事件面板新增「候选已发完」中文说明。
- 新增回归测试：已发候选在 AI 前被过滤、推荐 feed 不回退重发、选择器不再重复。
- 注意：这次修复只影响后续发送；已经产生的两条历史记录会保留。

## 0.31.0 — 2026-11-26
- 配置页 01–07 分区导航并入顶部 header 第二行，删除独立的吸顶导航条；不再出现两层毛玻璃叠加、导航条盖住卡片标题的问题。
- 分区导航只在配置页显示：进入配置页显示，切到首页/账户/记录/排查时隐藏，header 恢复紧凑高度。
- 点击分区后滚动到对应卡片，按 header 实际高度留出偏移；移动端 tabs 横向滚动。
- 更新 docs/ui.md 的布局说明与截图。

## 0.30.2 — 2026-11-26
- 「最近事件」不再把 `ai-rank` / `ai-fallback` 的原始 JSON 直接显示，改为中文摘要：
  - AI 排序：保留 N 个候选、过滤 N 个、来源（视频池/默认推荐）、是否面板选片；
  - AI 回退：未开启/未配置/返回空结果/缓存为空等原因和模式。
- 事件摘要中的账户内部 label（如 B）会映射为显示名（拍拍）；「排查」页的原始数据仍保留内部 label，便于定位 profile/会话文件。
- 说明：B 是「拍拍」这个账户的内部 label，不是另一个账户；API 会话文件和 profile 目录仍以 label 命名，因此日志原始数据里会看到 B。
- 无数据迁移；已有事件重新渲染后也会显示中文摘要。

## 0.30.1 — 2026-11-26
- 去除重复的账户启停入口：计划卡里的「运行状态 / 启用」下拉移除，统一由页面顶部的「暂停 / 继续」控制（立即生效）；计划页保留隐藏的启用状态，保存其他设置时不会把暂停的账户重新启用。
- 去除配置页头部的重复「运行中」状态 pill，状态只保留在页面顶部。
- 清理其他重复按钮：
  - 「04 纯 API 连接」移除分段控件下方的两个重复模式按钮，只保留分段控件。
  - 「07 高级与维护」移除重复的「立即发送一次」「重排今日」「把浏览器移到台前」。
  - 首页移除「今天的时刻表」里的重复「重排」和快速卡片里名不副实的「用浏览器发送一次」（实际走通用发送，且与顶部重复）；只保留顶部「立即发送一次」。
  - AI 连接移除「保存 AI 连接」，保留「保存并测试」（该按钮本来就会先保存）。
- 保留上下文相关的独立入口：账户页的多账户启停、首页纯 API 快速发送、数据库保存/测试、各视图自己的刷新按钮；这些不是同一上下文里的重复。
- 新增 `filterAgeEnabled` 等开关后的版本说明不变；本次仅 UI 去重和隐藏状态同步。

## 0.30.0 — 2026-11-26
- 「02 视频来源与筛选」的时效和互动门槛合并成一张**筛选条件表格**：视频发布时间、点赞、评论、收藏、转发各占一行，列为「指标 / 启用 / 条件 / 阈值」。
- 每一行都有独立开关。关闭后该指标不参与筛选（阈值保留）；开启时若原值为 0 自动填入建议值（点赞 1000、评论 10、收藏 5、转发 1；时效按来源填 7/30 天）。
- 视频发布时间也可关闭，关闭后不再限制发布时间；池搜索与推荐流共用一个开关，切换来源时时效范围自动显示。
- 新增保存字段 `filterAgeEnabled`、`filterLikesEnabled`、`filterCommentsEnabled`、`filterFavoritesEnabled`、`filterSharesEnabled`。旧配置自动迁移：阈值 >0 视为开启，时效默认开启。
- 调度器按开关执行：关闭的指标即使阈值不为 0 也跳过；关闭时效时 `maxAgeDays=0`，搜索/推荐/浏览器都不再做时间过滤；浏览器回退的「无法校验评论/收藏/转发」判断也只看已开启的指标。
- 配置页 pill 汇总为「时效 N 天 · N 项门槛 / 互动不限」；AI 助手快照包含各开关状态。
- 测试新增/更新：开关独立生效、关闭后忽略阈值、面板保存回读、调度配置暴露开关。

## 0.29.1 — 2026-11-26
- 修复纯 API 会话自动刷新完全失效：`browserUp()` 是异步函数却被当成同步布尔值判断，导致每次检查都误判为「浏览器占用」并跳过。改为 `await`，并用纯函数 `needsRefresh` 判断到期窗口。
- 导出会话前主动关闭占用 Chrome 配置的 browser-server（抖音画面或上一实例遗留进程），拿到 profile 后再启动临时浏览器；手动「导出 / 刷新会话」同样生效。
- 应用启动时清理上一实例遗留的 browser-server，避免 profile 被长期占用。
- 自动刷新失败后 10 分钟重试（成功仍为 30 分钟冷却），保留系统通知。
- 会话区提示补充：到期前 2 小时自动刷新，导出会先关闭抖音画面，完成后按需重开。
- 新增 `src/session-refresh.js` 和对应单测；导出失败/占用时给出更明确的错误。

## 0.29.0 — 2026-11-26
- 视频筛选新增**互动指标门槛**：点赞数、评论数、收藏数、转发数四个下限，0 表示不限；低于门槛的候选直接跳过。纯 API 搜索和推荐流都从 `statistics` 读取四项指标。
- 指标过滤在屏蔽词/时效之后、AI 筛选和随机选片之前执行；过滤后没有候选会给出「没有达到互动指标（点赞≥…、收藏≥…）」的明确提示。
- 浏览器回退只能从卡片读到点赞数：只设点赞门槛时仍可回退；设置评论/收藏/转发门槛时不再盲目回退浏览器，避免发出未校验的视频。
- 配置页「02 视频来源」新增「互动指标筛选」四项输入和启用数量提示；AI 助手快照/配置草案同步包含指标门槛。
- 推荐流的 AI 排序提示词补充评论/收藏/转发数，排序时可参考互动量。
- 新增测试：指标归一化/过滤、搜索与推荐候选指标提取与过滤、不达标时的回退策略、面板配置往返、AI 草案。

## 0.28.0 — 2026-11-26
- 把「随机分配 / 手动配额 / 定时连发」合并成统一的**触发计划**：一行一个触发点，可选「固定时间」或在「时间范围」内随机触发；每行单独填条数，条数大于 1 时按秒级间隔连续发送。
- 配置页大幅简化：移除模式选择、每天条数、发送时段、最少间隔、拟人化/随机延迟；只保留触发点列表和「发送节奏」（间隔上下限、时长下限、兜底秒数）。
- 只保留一个「保存设置」按钮（发送计划卡片底部）；预览改为只读，不再需要「保存并生效」二次应用。
- 旧配置自动迁移（只在读取时转换，保存时写入新结构）：0.27 的时间点→固定触发点；旧「手动配额」时段→范围内随机触发点；旧「总数 + 时段」按各时段时长分配条数。
- 调度器只跑统一执行器：每个触发点独立执行/跳过/中止，后续触发点照常；随机触发点在当天首次生成后固定，重启不会重新抽取。
- 首页进度与时刻表按触发点展示；`/api/config`、`/api/preview`、`/api/data` 改为 `schedulePoints` / `schedule` 结构；AI 助手、受控操作同步支持。
- 移除已失效的拟人化、最少间隔设置和 AI `set_humanize` 操作；旧字段保留在数据库中但不再使用。
- 测试更新：触发点归一化、旧配置迁移、范围内随机时刻、逐点跳过/失败继续、面板与 AI 往返。

## 0.27.1 — 2026-11-26
- 修复从 0.26 升级时，旧版单点连发状态（没有 `points` 列表）被当成空白状态，导致当天已完成的连发重跑一轮、重复发送。现在启动时会迁移旧状态（保留已发条数、done/skipped/aborted/running），已完成的点不会重放。
- 新增迁移单测：旧版完成态不重跑、旧版进行中保留进度。

## 0.27.0 — 2026-11-25
- 定时连发支持**多个时间点**（最多 12 个），每个时间点独立配置条数；时间点自动按时间排序、同一分钟去重。
- 每个时间点独立执行与容错：某个点错过 30 分钟或中断 10 分钟只跳过该点，发送失败重试 1 次后中止该点，后面的时间点照常执行。
- 兼容 0.26 的单点配置：数据库里没有 `burstPoints` 时自动用 `burstStart`/`burstCount` 作为单点；保存时同时写入 `burstPoints` 和旧字段。
- 配置页改为时间点行编辑（添加/删除/逐点条数），预览逐点显示条数与预计结束；区间、时长下限和兜底秒数仍为全局共用。
- 首页进度按全部时间点合计；时刻表按时间点展示 ✓ / 跳过状态，下一次发送时间显示到秒。
- 重置按钮清空今天进度；第一个时间点已过则立即开始，后续时间点仍按各自时间执行。
- AI `set_schedule` 支持 `burstPoints` 列表；快照、`verify`、`status`/`plan` 适配多点配置。
- 测试覆盖多点排序/去重、状态迁移、逐点跳过/失败继续、面板往返与预览。

## 0.26.0 — 2026-11-25
- 新增「定时连发」排班模式（`scheduleMode=burst`）：到设定时间点（`burstStart`，HH:MM）后连续分享，间隔在 `burstMinSec`–`burstMaxSec`（默认 10–50 秒）之间随机，发够 `burstCount` 条即停。
- 间隔下限「不短于上一条视频时长」（默认开启）：纯 API 从 `aweme.video.duration` 取毫秒时长，浏览器回退从卡片时长角标解析；拿不到时长时用可配置兜底秒数（`burstFallbackSec`，默认 15，0 表示不兜底）。间隔按「上一条开始分享 → 这一条开始分享」计算。
- 连发进度按账户、按天存 `account_settings.burstState`，调度重启后从剩余条数继续；中途改配置保留已发数量并重新锚定下一条；当天发完后改配置不会重跑，面板可「重新开始今天的连发」。
- 容错：开始时间已过 30 分钟跳过当天；中途停机超过 10 分钟跳过剩余条数；单条失败 15 秒后重试 1 次，仍失败中止当天。连发不套用拟人化随机延迟与自然分享（后者会在 1–2 条之间 ~2 秒连发，破坏「等上一条播完」）。
- 配置页新增连发表单、实时预估（约几秒/条、结束时间、今天进度）与预览；切换模式时自动隐藏时段/每天条数，离开连发模式会清理当天进度。
- 首页沿用进度卡与时刻表：计划数=连发条数，下一次显示到秒；`/api/data` 增加 `scheduleMode`/`burst`，`/api/config` 增加连发字段与 `burstState`，新增 `POST /api/today/burst-reset`。
- AI 助手的 `set_schedule` 支持切换连发与调整参数；账户快照包含连发配置和进度；`verify`/`npm run plan`/`npm run status` 适配连发。
- 新增测试：`burst.test.js`（区间、时长下限、状态机）、`scheduler-burst.test.js`（发送 + 进度落库 + 当天不重复），面板测试覆盖连发配置往返、预览、进度和模式切换清理。

## 0.25.0 — 2026-11-25
- 修复顶栏玻璃背景/圆角效果丢失：清理了重复拼接的 `.topbar` CSS 规则，`::before` 毛玻璃层恢复。
- 新增鼠标跟随背景氛围：两层柔光缓动追踪指针，色相在蓝/紫/青间自然过渡；离开后回到中心，支持减少动态效果与浅色主题。
- 配置页改为顶部 7 分区二级菜单 + 全宽单栏内容，移除左右双栏；高级区新增「发送文字附言」开关（naturalText），关闭后自然分享不读评论、不调 AI、不发文字。
- 左侧主导航加入入场错峰、光扫、图标与激活条动效。
- 自然分享附言去模板化：JSON 生成 temperature 从 0 提升到 1.0，提示词要求抓视频具体细节/评论反应并随机语气，过滤「刷到/感觉可以/蹲一波/绝了」等机械句，fallback 也改为评论或标题细节。
- 修复自然分享文字附言被渲染成黑屏视频：IM 发送模板外层 message_type 原为视频类型 8；发送文字时现在覆盖为 legacy text 类型 7，并补全文本消息字段。此前 HTTP 返回成功只代表服务端接收，客户端仍按视频渲染。
- 手动发送增加 90 秒防连发锁：发送中拒绝并发，刚发完的 90 秒内拒绝再次手动发送；首页、配置和浏览器发送按钮同步禁用，避免双击/多客户端叠加自然分享。
- 修复分类弹窗子分类排版：子项改为复选框与文字同一行，桌面双列、移动端单列，行高压缩到 32px，不再每个子类占一整行。
- 修复重复排班：清理遗留 LaunchAgents，并为每个账户的 scheduler 增加单实例锁；发现旧排班进程会先接管/停止，避免同一账户被两个调度器并发发送。
- 重做记录表：移除重复的「来源」列，改为 8 列固定布局；标题/作者/好友自动省略，赞和结果固定可见，结果列改为紧凑状态；CSV 同步移除来源列。
- 新增独立「排查」页：事件按发送/配置/连接/异常分类，显示可读标题与摘要，支持搜索、类型筛选、异常计数、原始 JSON 折叠；首页/配置/记录改为紧凑摘要 + 入口。
- 视频分类改为独立弹窗（桌面居中、移动端底部抽屉），增加已选数量、关闭按钮和背景遮罩；弹窗打开时隐藏桌宠，避免遮挡底部操作。
- 长提示改为统一「?」帮助按钮：悬停/聚焦/点击展开浮层说明，淡入上浮 + 脉冲动画，支持键盘、触屏和 Escape；已用于首页快速发送、好友自测、AI 筛选和拟人化/自然分享说明。
- 修复首页「最近发送」表头/行错位：表头恢复为 5 列并与数据对齐，增加最小宽度和表头不换行；结果列改为紧凑状态（自然分享/API/失败），完整信息放 title。
- 视频分类改为分组多选下拉；父分类可用 AI 泛化生成子分类（可填洛丽塔/cosplay 等方向），持久化到 pools + pool_hierarchy，并只默认给当前账户启用；支持搜索、全选、清空和下拉保存。
- AI 助手从静态 SVG 换成 dsh-pet（MIT）透明动画桌宠：可拖拽/记忆位置、点击开聊、右键动作菜单、思考/回复/报错/睡觉状态动画、点击唤醒；保留我们的 AI 对话与操作能力。
- 新增纯 API 自然分享：随机 1–2 个视频、读取公开评论、AI 生成 1–2 句口语附言，按“视频卡片 → 文字消息”的顺序发送；复用会话、保留人类间隔。文字消息使用同一 IM 模板的 `aweType:700` 内容。
- 新增拟人化发送（默认开启，可关）：计划时刻后 0–90 秒抖动、发送前 1–4 秒停顿、发送后 1.5–6 秒冷却；浏览器临近发送才启动；纯 API 好友轮换修复为按当天成功次数选择并避免连续同一好友。
- 排班新增「手动配额」：可逐时段填写固定数量，合计为当天总数；保留「随机分配」模式。AI 操作与预览支持手动逐段数量。
- AI 浮窗/对话头更换为原创「青羽」二次元吉祥物（蓝发、羽翼、光环、音符），带呼吸浮动、眨眼、翅膀摆动、音符飘动和光环旋转动画；尊重 `prefers-reduced-motion`。
- AI 浮窗增加写入模式：默认「确认一次」（一批操作只确认一次）和「AI 自动执行」；读操作不需要确认。AI 操作名增加别名兼容，普通聊天不再因强制 JSON 报「没有返回合法 JSON」。
- 新增 AI 受控操作：浮窗可提议暂停/继续、排班、视频来源、AI 筛选、屏蔽词/视频池、重排、刷新会话和立即发送；默认「确认一次」模式下一批操作只点一次确认；也可切换「AI 自动执行」；服务端白名单校验并记录 `ai-action`。
- AI 连接「保存并测试」改为先保存当前表单再调用测试，修复填了 Key 但只点测试仍提示「AI 未启用或缺少 API Key」的误解。
- 新增全局浮动 AI 对话：所有页面右下角入口，支持连续上下文、快捷问题、清空和 Enter/Shift+Enter；只读，不发送、不直接改配置。
- AI 视频筛选提为「02 视频来源」的账户级开关；推荐源和池搜索的纯 API 选片都走 AI，浏览器回退不使用 AI。
- 配置页重新排版：顶部账户摘要 + 分区导航；计划 / 视频来源 / 好友 / 连接 / AI / 数据库 / 高级分区；视频池 chip 化、推荐与池搜索字段按来源显隐；折叠会话、AI 连接、数据库连接，补齐移动端布局。

- **每账户独立配置**:新增 `account_settings` / `account_pools`。间隔、视频时效、屏蔽词、池延迟、发送模式、视频来源、每天条数都按账户保存；
  迁移 006 把旧全局值复制到各账户；`settings` 保留为默认值/应用级配置。
- **配置简化**:配置页基础区只留「运行状态 + 每天条数 + 视频来源 + 时段起止」；技术项收进「高级设置」。
  时段不再需要每段 min/max，`planner.planDayRandom` 按容量随机分配条数和时刻；容量不足会明确提示。
- **调度即时生效**:每个时段发送前重新读取账户配置；长等待改成可中断 sleep，暂停/恢复不必等下一轮循环。
- **配置写入按账户**:`/api/config` / `/api/apply` 可携带 `account`，慢请求/多标签页不会写错账户；保存时保留旧时段 min/max 以支持回退。
- **默认推荐视频源（纯 HTTP）**:导出纯 API 会话时额外捕获首页 `/tab/feed/` URL；`apiSender.collectFeedCandidates` / `pickFromFeed`
  用捕获 URL + cookies 重放，过滤直播/图文/广告/屏蔽词/30 天重复；`videoSource=pool|recommend` 按账户配置，推荐源只走 API、不启动浏览器。
  `sends.source` 记录来源（迁移 006 / 007），记录页/CSV 显示「视频池 / 默认推荐」。
- **AI（默认关闭）**:新增 OpenAI-compatible AI 客户端（`data/ai.json`，0600）；AI 运维助手（只读问诊/日报上下文）与自然语言配置草案；
  推荐源可选 `moderate`（安全/广告过滤）或 `rank`（过滤+排序），确定性规则先执行，AI 超时/JSON 非法自动回退随机。不会把 cookies/模板/userid 发给模型。
- **可选 MySQL / PostgreSQL（默认仍 SQLite）**:配置页新增数据库卡片，可保存/测试连接；外部后端通过 worker + 同步门面接入，
  现有 repos 仍保持同步 API；新增外部库 schema、逻辑备份、`doctor`/`verify` 检测。切换后需要重启应用生效。
  > 外部后端：MySQL 用 ephemeral MySQL 8 回归、PostgreSQL 用 pg-mem 回归（`npm run test:mysql` / `npm run test:pg:real`，另有默认的 pg-mem 测试）；真实实例仍需你的连接信息联调。推荐源 feed 重放需要实测签名有效期（失效会返回 403，需重新导出会话）。
- 推荐 feed 捕获增强：导出前打开首页、点击「推荐」tab 并滚动（直接 `?recommend=1` 可能被重定向到精选）；支持 v1 GET `/aweme/v1/web/tab/feed/` 和 v2 POST `/aweme/v2/web/module/feed/`（含 headers/body）；未捕获时输出并保存脱敏的 `feedPaths`，面板显示最近相关请求路径，事件记录 `feed-capture-missing`。
- 推荐流独立时效 `recommendMaxAgeDays`（默认 30 天，0=不限；高级设置可调），不套用池搜索的 2-7 天时效。
- 2026-11-25 真实账号 POC：发现 `/jingxuan` 精选页走 v2 module feed（module_id=3003101，内容可能偏垂类），真正的「推荐」tab 是 v1 `tab/feed`；导出改为点击推荐 tab 并优先捕获 v1。
- v2 feed 重放在 0/5/10/22/30 分钟均成功；v1 推荐 feed 单次返回较少（实测 4 原始/2 候选），内容随账号兴趣变化。导出好友支持 `--friend` 并优先选择有效好友。
- 新增测试：账户级配置隔离、随机排班、feed 候选过滤、AI ranker/client、数据库配置/schema、dashboard 配置/预览/DB/AI 接口（共 129 项，真实 MySQL/PG 集成测试默认跳过）。

## 0.24.2 — 2026-11-25

- **顶部页头滚动展开（背景层 morph）**:改为只让独立的背景层向左右伸展，页头内容不再参与宽度重排；
  滚动进度使用平滑曲线，副标题淡出、标题轻微缩小；向上滚回时反向恢复。
- **顶部页头滚动展开**:初始为内容宽度圆角卡片；向下滚动 0-140px 期间左右外边距连续收拢、
  宽度扩展到主内容区左右边缘（不覆盖侧栏），圆角同步收平；向上滚动反向收拢。
- **卡片与文字清晰度**:卡片增加极淡的玻璃底（浅色/深色分别适配），文字色阶加深/提亮，
  正文/表格/说明文字略微增大，表头和 eyebrow 提高对比度；贝母背景仍固定为一整层。
- **背景固定、修复滚动色带**:`body` 贝母渐变改为 `background-attachment: fixed`，滚动时背景不随内容位移，避免卡片边界处出现横向颜色分割。卡片样式保持 0.24.2。
- **去掉卡片填充和 backdrop-filter**:滚动时不再出现矩形色块或模糊边界；卡片只保留边框/阴影，
  页面级贝母光晕直接穿过卡片、表格和折叠区，背景与内容区保持同一层颜色。
- 表格、账户行、折叠区的浅色底同步降为透明/极淡，避免局部出现另一块白底。
- 保留顶部玻璃条和侧栏导航的独立可读性；输入框/按钮仍不透明。


## 0.24.1 — 2026-11-25

- **头部改为玻璃条**:顶部标题/操作区不再是一条通栏灰带，改为和卡片一致的圆角玻璃表面，
  去掉底部渐变线；操作按钮向内收，窄屏不再贴边。
- **贝母色连成整体**:进一步降低卡片、表格、账户行、侧栏的白色遮罩，让页面级珍珠光晕透过表面，
  背景与卡片共享同一层颜色，而不是白色卡片盖在彩色背景上。
- 深色主题下卡片也保留轻微环境色；输入框/按钮仍保持不透明以保证可读性。
- 移动端顶部导航改为两行：品牌+主题/导航页签，避免 390px 下品牌和页签被挤成竖排。


## 0.24.0 — 2026-11-25

- **全局贝母氛围**:取消每张卡片独立的粉/青径向渐变和首页卡片光斑，改为页面级珍珠光晕；
  卡片统一为半透明玻璃表面，侧栏/卡片/表格共享同一层全局颜色，不再出现每张卡片各自一色。
- **账户页简化重排**:当前账户与添加账户改为两栏；扫码添加作为唯一主按钮，手动创建/端口/首好友
  收进「高级选项」；重命名和技术信息折叠；互关好友改为可折叠区块；移除重复的暂停/继续/重启
  按钮和独立「多账户说明」卡片。
- 窄屏下添加账户表单改为单列，标签和输入框不再错位；700px/390px 下无横向滚动。
- 更新 `docs/assets/ui-accounts.png`、`docs/assets/ui-home.png` 截图。


## 0.23.0 — 2026-11-25

- **只发最近发布的视频**:新增「视频最多几天前」配置（默认 7 天，范围 1-30）。API 选片会带
  `sort_type=2`（最新发布）+ `publish_time` 搜索过滤，再用 `create_time` 做精确年龄过滤；
  浏览器选片会从卡片上的「3天前/昨天/日期」解析发布时间并过滤。超过期限的视频不会发送。
- 搜索接口对所有视频池改为按发布时间倒序取数，解决第一页全是老视频时被误判为无候选的问题。
- 配置页新增「视频最多几天前」；调度、快速发送和 CLI `api:send` 共用该设置。
- 新增 `parseAgeDays` / `publishWindow` / `filterRecent` 及对应测试。


## 0.22.0 — 2026-11-24

- **视频池随机化**:每个池除基础关键词外增加 3 个同类搜索词（如韩剧 / 韩剧推荐 / 韩剧解说 /
  韩剧混剪），每次发送随机选一个；不再整个池永远只搜同一个词。
- **候选扩大**:API 选片不再按点赞取前 8 条，而是从搜索第一页的全部有效候选中随机；
  浏览器选片也改用全部抓取到的卡片，不再只取高赞前 8。捕获的搜索 URL 会强制从 offset=0 开始。
- **30 天去重**:发送前读取最近 30 天成功发送的 `video_id` / 标题，优先跳过已发过的视频；
  只有候选全部重复时才回退，避免因去重导致发送失败。
- 浏览器选片现在使用池的搜索关键词（此前误用了池名称），并正确处理 `@acg` 分类页。
- 新增 `src/video-picker.js`、`repos.listRecentSentVideos` 和对应单元测试。


## 0.21.1 — 2026-11-24

- 控制台侧栏品牌名与页脚显示当前版本号（`v0.21.1`）；版本由 `package.json` 注入页面，
  不额外请求接口；应用托盘「关于」仍显示同一版本。


## 0.21.0 — 2026-11-24

- **快速发送改为互关好友下拉多选**:首页「快速发送（纯 API）」不再列出会话捕获的好友/群聊，
  改为互关好友下拉框：支持搜索、全选、清空、多选摘要和已选数量；发送时仍可多选一次发送。
- 互关列表首次获取/刷新（10-30 秒，会拉起浏览器）后缓存到本机设置；之后打开首页直接读取缓存，
  显示更新时间和是否过期；发送时可用缓存里的 userid 给尚未导入账户好友的互关建会话。
- 新增 `GET /api/accounts/mutual-friends` 读取缓存；`POST` 保持原有的刷新并写缓存逻辑。
- 修复窄屏下 `.main` 被内容撑宽导致整页横向滚动的问题；移动端下拉多选可正常使用。
- 新增截图 `docs/assets/ui-quick-send-mutual.png`。


## 0.20.0 — 2026-11-24

- **好友轮换**:排班发送不再纯随机选好友，而是按当天成功发送次数最少优先；次数相同的
  好友之间才随机。同一天会先让每位启用好友各收到一条，再进入下一轮，避免连续多次发给同一位。
- 纯 API 和浏览器两条发送路径共用同一套轮换选择；失败发送不计入次数，所以失败重试仍可继续。
- 新增 `src/friend-picker.js`、`repos.friendSendCounts` 和 5 个轮换单元测试。
- 注意：若启用好友数少于当天条数，发完一轮后仍会开始第二轮（按最久未发优先）；
  要严格「每位好友每天最多一条」，需要把每日总数调到不超过好友数，或后续加开关。


## 0.19.2 — 2026-11-24

- **互关好友分页修正**:网页端 `following/list` 的下一页游标是响应里的 `min_time`，不是 `max_time`。
  之前回传 `max_time` 只会重复读取列表顶部：测试账号 62 位关注只扫描到 49 位、只识别出 2 位互关；
  改用 `min_time` 后完整扫描 62 位，识别出 6 位互关。
- 互关接口响应新增 `complete`（是否扫完全部关注）；分页中断时 `errors` 会带上原因。
- 接口调研：网页端没有独立的互关/好友列表接口，仍需 `following/list` + `follow_status=2` 过滤；
  Desktop IM 的 `/aweme/v1/web/familiar/list/` 需要桌面端签名票据，现有网页登录态无法直接调用。


## 0.19.1 — 2026-11-24

- 修复 0.18.0 误删 `updateFriendsCount` / `selectAllFriends` 导致首页快速发送区加载中断：
  有可用纯 API 会话时，首页会显示「首页加载失败：updateFriendsCount is not defined」，
  侧栏账户/服务状态停在加载态，「全选可发送」按钮也会报错。
- 恢复已选好友计数（「已选 N 位 / 可以勾选多个好友」）和全选/清空逻辑。


## 0.19.0 — 2026-11-24

- **左下角快速切换账户**:侧栏账户卡片改为下拉入口，点击（或聚焦后按 ↑/↓）展开账户浮层，
  列出全部账户的昵称、运行/暂停状态与好友数，当前账户带 ✓；点击任意账户立即切换，
  不需要先跳到账户页确认。切换只影响面板查看的数据，其他账户继续按各自排班发送。
- 浮层实时拉取 `/api/accounts`；切换后首页/配置/记录自动刷新；键盘支持 ↑↓/Home/End，
  Esc 或点击浮层外部关闭；移动端隐藏侧栏入口。
- 账户卡片增加下拉箭头与悬停/展开态反馈，浅色主题同步适配；新增截图
  `docs/assets/ui-account-switcher.png`。


## 0.18.0 — 2026-11-24

- **互关好友**:账户页新增「获取互关好友」——通过已登录浏览器分页读取关注列表，
  用 `follow_status=2 / relation_label=好友` 识别互相关注（不再需要粉丝列表取交集），
  显示账户昵称、关注数/粉丝数/互关数；可勾选或全部添加为发送好友。
- 好友表新增 `userid`（schema 005）：从互关导入的好友会带数字 userid，
  纯 API 发送时可直接用 `conversation/create` 建会话，不再要求该好友出现在导出会话的最近列表里。
- 首页多选好友会包含「账户好友（有 userid）」；配置页好友标签对这类好友显示「纯 API 可用」。
- 互关接口：`POST /api/accounts/mutual-friends`（自动拉起浏览器，最多 30 页关注/粉丝）。
- 已知限制：读取的是当前登录账户自己的互关；超大列表分页可能不完整。


## 0.17.0 — 2026-11-24

- **扫码添加账户**:账户页新增「扫码添加账户」——自动创建账户、分配端口/profile、打开浏览器窗口，
  手机扫码登录后自动读取抖音昵称并更新账户显示名（可留空名称）；账户默认暂停，添加好友后点继续。
- 新增 `POST /api/accounts/add-qr` 与 `POST /api/accounts/detect-name`；账户页可手动「识别抖音昵称」。
- 修复非 ASCII 账户名的 profile 目录可能重名的问题（slug + hash）。
- 扫码流程会同时把浏览器窗口移到前台并打开面板实时画面，方便直接扫码。


## 0.16.0 — 2026-11-24

- **白天 / 黑夜模式**:侧栏底部新增主题切换按钮（当前模式显示「白天模式 / 黑夜模式」），
  选择保存在 localStorage，重启应用后保留；首次打开跟随系统外观。
- 新增完整浅色主题：背景、侧栏、顶栏、卡片、输入框、按钮、标签、表格、弹窗、Toast 等
  全部适配；图标/圆点/进度条/表格 hover 在浅色下重新调色。
- 移动端保留主题切换入口。
- 支持 `color-scheme`，原生复选框/下拉框/滚动条跟随主题。


## 0.15.0 — 2026-11-24

- 顶部状态/操作区统一：状态标签与按钮同高（38px）、同圆角（10px）、同字号内边距；
  「暂停 / 继续 / 重启服务」统一为深色描边按钮，「立即发送一次」为蓝色主按钮；状态带圆点。
- UI 整体视觉统一与动效：
  - 全局背景光晕；卡片 hover 浮起/描边高亮；主按钮阴影与按压反馈；
  - 侧栏激活项左侧光条、hover 位移；页面切换淡入位移；顶部栏吸顶毛玻璃；
  - 进度条流光、运行状态圆点呼吸、标签/好友多选 hover、表格行高亮、toast 毛玻璃；
  - 统一输入框 focus 光环、滚动条样式，并支持 `prefers-reduced-motion`。
- 其他按钮（继续）改为绿色柔和描边，保持和深色系一致。


## 0.14.2 — 2026-11-24

- 统一顶部操作区控件风格：高度 38px、圆角 10px、同一字号/内边距；
  「暂停 / 继续 / 重启服务」统一深色描边按钮，「立即发送一次」保留蓝色主按钮；
  状态标签与按钮同高同圆角，并带状态色圆点（运行中/已暂停/未运行）。


## 0.14.1 — 2026-11-24

- 首页「快速发送」直接列出**会话捕获的全部好友**（不再要求先加入账户好友列表），复选框多选，
  支持「全选可发送 / 清空」；选中数量实时显示。
- 不在会话捕获列表里的账户好友会以「未捕获」灰显，提示重新导出会话；配置页好友也标注
  「纯 API 可用 / 未捕获」。
- 修复：之前多选好友只能看到账户好友列表里的少数人，导致「怎么选多个好友」不直观。


## 0.14.0 — 2026-11-24

- **账户显示名称**: accounts 新增 display_name；导出会话时自动从 self userid 识别登录账户昵称
  （本次识别为「拍拍」），面板/托盘不再以内部 label B 展示。账户页可手动改名。
- **多账户同时排班**: host 为每个账户各起一个 scheduler 子进程；所有账户按各自时段、计划、
  浏览器 profile 独立同时发送。面板「切到面板」只切换查看数据，不停止其他账户。
- **每账户好友列表**: 新增 friends 表（旧 accounts.friend 自动迁移）。排班时从启用的好友里随机轮换；
  支持自动轮换 + 手动多选发送；配置页可添加/启用/删除好友。
- **多好友手动发送**: `POST /api/api-session/send` 支持 `friends: []`，同一视频依次发给所选好友；
  首页快速发送改为多选好友。
- **纯 API 会话按账户独立**: 会话保存在 `data/api-sessions/<account>.json`，旧的
  `data/api-session.json` 自动迁移；自动刷新按账户分别检查。
- **账户管理 UI**: 账户页可添加账户（默认暂停等待扫码）、改名、暂停/继续、切换面板；
  CLI 新增 `account rename`，`account add/switch` 适配。
- 修复账户切换/暂停会重启所有调度的问题；调度子进程会按账户自行读取最新状态。
- 版本 0.14.0。


## 0.13.0 — 2026-11-24

- **控制台重构为四页**:
  - 首页:今日进度/纯 API/浏览器三块状态、成功率/今日失败/最常分类/累计、时刻表、分类分布、
    快速发送(选好友/试选片/发送)、最近发送、最近事件、实时画面弹层。
  - 账户:当前账户详情(好友/端口/时段/累计/profile)、全部账户列表与切换、添加账户说明。
  - 配置:发送计划(好友/间隔/总条数/时段/视频池/屏蔽词/预览/安全模式)+ 纯 API 会话
    (模式切换/自动刷新/好友列表/导出会话)+ 维护工具 + 事件。
  - 记录:筛选(搜索/分类/结果)、成功与失败统计、分页表格、CSV 导出、事件日志。
- **账户切换**:新增 `activeAccount` 设置、`POST /api/accounts/switch`、CLI `account switch <label>`;
  切换会自动重启调度,面板/调度器/应用托盘都会跟随当前账户。
- 记录表格补充“好友”列;修复纯 API 卡片好友数/自动刷新开关等显示细节。
- 构建产物版本 0.13.0。


## 0.12.1 — 2026-11-24

- 面板「⚡ 纯 API 发送」新增**好友选择器**：展示导出时捕获的好友列表，可选择任意好友
  「只试选片」或「发送给所选好友」；新增 `POST /api/api-session/send {friend, dry}`，
  通过纯 API 建会话并发送（成功写入 sends，toast 为 HTTP API (panel)）。
- `GET /api/api-session` 返回完整好友列表（`friends: [{name, userid}]`）与 `friendCount`。
- 已用「拍拍」实测：纯 API 建会话 + 发送成功（服务端返回 message id）。


## 0.12.0 — 2026-11-24

- **任意好友**:会话导出时额外捕获 `conversation/create` 模板与分享面板最近好友列表；
  发送给非默认好友时先调 `/v2/conversation/create` 建会话，再复用同一发送模板，
  **不需要重新导出模板**。CLI：`api:send --friend <名字>`、`api:friends`。
  限制：名字需在导出时捕获的最近好友列表里（可在导出前先和对方聊一下）。
- **会话自动刷新**:应用每 5 分钟检查一次；距过期不足 2 小时（`API_REFRESH_BEFORE_HOURS`）时
  自动在后台导出新会话（最小化浏览器、不发送消息），有通知；浏览器忙/导出中会跳过，
  失败后 30 分钟内不重试。托盘和面板都可开关自动刷新。
- **面板显示纯 API 状态**:面板新增「⚡ 纯 API 发送」区块：会话是否可用/年龄/有效期/好友数/模板、
  当前发送模式，以及「导出/刷新会话」「切换自动刷新」「纯 API 优先 / 仅浏览器」按钮。
- 会话格式升到 v2（含 createTemplate/friends），旧 v1 会话仍可用于默认好友发送；
  建议重新导出一次以获得任意好友与自动刷新能力。


## 0.11.1 — 2026-11-24

- 面板「立即分享一次」不再无条件先启动浏览器：交给 `sendOne` 按模式决定（纯 API 模式完全不启动浏览器，
  需要回退时自动启停）。
- 发布前修复：CI 构建显式 `--publish never`（无 GH_TOKEN 时不再尝试发布，0.11.0 的 CI Windows 构建因此失败过）。


## 0.11.0 — 2026-11-24

- **纯 API 发送模式（实验）**：发送不再必须启动浏览器。
  - `api:export`：短暂启动一个最小化浏览器，走一次分享流程并**中断发送**，只导出
    cookies + 一条 protobuf 发送模板（默认 12 小时有效，`API_SESSION_MAX_HOURS` 可调）。
  - `api-sender`：带 cookies 直接调用只读搜索接口选片，再用模板构造
    `POST imapi.douyin.com/v1/message/send` 发送视频卡片；整条链路没有浏览器进程。
  - 调度器 `sendMode`：`auto`（默认，API 优先、失败自动回退浏览器）/ `browser`（旧行为）；
    回退与失败都会写 events（`api-session-invalid` / `api-send-rejected` / `api-send-error`）。
  - CLI：`api:export` / `api:status` / `api:send` / `api:mode auto|browser` / `api:clear`；
    托盘菜单新增「纯 API（实验）」子菜单（优先级开关、导出会话、会话状态）。
  - 安全：会话文件 `data/api-session.json` 含 cookies/ticket，0600 权限、位于 gitignore 的 data/ 下。
- 修复 `send-once` 在纯 API 模式下也会先启动浏览器的问题（现在由 sendOne 按需启动）。
- 文档：`docs/api-mode.md`；`docs/api-poc.md` 记录验证过程与限制。


## 0.10.0 — 2026-11-24

- **自带浏览器版**:`npm run browser:install` 把 Playwright 的 Chromium(Chrome for Testing)
  装进 `node_modules/playwright-core/.local-browsers`,打包时复制到
  `Contents/Resources/playwright-browsers`;应用通过 `BROWSER_CHANNEL=chromium` +
  `PLAYWRIGHT_BROWSERS_PATH` 使用它,不再依赖系统 Chrome。
- 自带浏览器版使用独立配置目录 `<dataDir>/profile-*-chromium`(不碰系统 Chrome 的登录态,
  首次需要在应用内画面里重新扫码);标准版行为不变。
- `scripts/build-app.js`:一个构建入口,`--variant standard|bundled` 产出
  `heartbeat-delivery-*` / `heartbeat-delivery-bundled-*` 两种 dmg;CI 同时构建两个版本。
- `doctor` 会检查内置 Chromium 目录;「关于」里显示当前使用的浏览器。


## 0.9.1 — 2026-11-24

- **多屏隐藏更彻底**:隐藏模式从「把窗口挪到 -20000,-20000」改为**启动即最小化**。
  实测 macOS 会把完全出屏的窗口拉回显示器边缘(多屏时露出约 40px),最小化后
  `kCGWindowIsOnscreen=false`,但截图/点击照常工作(Playwright 默认禁用后台节流)。
- 「窗口移到台前」先在最小化状态下恢复,再设置坐标(单次 CDP 调用会被忽略);恢复后会落在
  **当前鼠标所在显示器**的左上角,不再固定主屏 80,80。
- 应用内「抖音画面」窗口在**主窗口所在显示器**居中打开(多屏不再跑到主屏)。
- 启动时先最小化再导航,减少首屏加载期间多屏露出的可能。


## 0.9.0 — 2026-11-24

- **隐藏窗口模式**:自动化的 Chrome 默认启动在屏幕外(`--window-position=-20000,-20000`),
  不再弹窗打扰;需要扫码或过验证时用面板把窗口移到台前。
- **面板内嵌浏览器画面**:`/api/screen` 实时截图 + `/api/click` 坐标点击 + `/api/window` 显示/隐藏。
  扫码、完成「点击两个形状相同的物体」都可以直接在面板里操作,不需要切到 Chrome 窗口。
- `browser-server` 新增 `/screen` 与 `/window`(通过 CDP `Browser.setWindowBounds` 移动窗口)。
- **应用内抖音画面窗口**:Electron 托盘/菜单新增「抖音画面…」;扫码登录改为在应用内画面中完成,
  不再提示去 Chrome 窗口;发送时 Chrome 保持屏幕外,只有登录/验证码需要人看画面。
- **改名**:应用显示名从「抖音转发」改为「心动投递」(Heartbeat Delivery,`appId com.dsh.heartbeat-delivery`),
  旧版 `settings.json` 会自动迁移;npm 包名与仓库名保持不变。


## 0.8.0 — 2026-11-24

- **自包含**:浏览器配置目录从 `browser-test/profile-B` 迁到 `douyin-forwarder/data/profile-B`,
  数据库里的 `profile_dir` 同步更新。迁移后实测 `loggedIn=true`、无验证页。
  整个程序现在只依赖自己目录内的 `data/`。
- 修复 `account move-profile` 未传 `--to` 时把子命令名当成路径的问题(会落到 `./move-profile`)。
- 面板 `ACCOUNT=<label>` 环境变量可指定展示/操作的账号(多账号时用)。
- 清理:删除临时测试账号与 572MB 的 profile 副本,关闭测试用面板实例。


## 0.7.0 — 2026-11-24

- `docs/architecture.md`:分层与依赖方向、browser-server 的 HTTP 契约、扩展点、失败模型、测试策略。
- `GET /api/accounts`:账号列表(端口/好友/时段数/累计发送/配置目录),面板头部显示当前账号概要。
- `account move-profile`:安全搬移浏览器配置目录,带锁检测(端口在监听或存在 `SingletonLock` 直接拒绝)。
- 实测:`move-profile` 正常搬移并在数据库更新路径;锁定时正确拒绝且不动文件。


## 0.6.0 — 2026-11-24

- **浏览器层测试**:新增 `test/picker.test.js`,用本地 fixture 页面验证卡片提取与标题定位,
  不访问抖音。5 个用例覆盖 `EXTRACT` / `parse` / `OPEN_STEP` 命中与未命中。
- **导入保护**:重复导入不再覆盖「今天正在执行的计划」(除非 `--force`),避免像之前那样
  把已发/失败状态和时间表一起冲掉。`migrate` 新增 `--force`。
- `picker.js` 导出 `EXTRACT` / `OPEN_STEP` / `parse` 以便测试。
- 测试总数 25。


## 0.5.0 — 2026-11-24

- **导航节流**:每个池子扫描后随机停顿(默认 2500ms + 0–2000ms 抖动),对应人机验证的根因——
  连续页面加载。可在面板「池间延迟」调整(0–30000ms)。
- 面板新增「最近事件」折叠区,直接读 `events` 表,排障不用再开终端。
- `GET /api/events?limit=N` 接口。
- `settings.poolDelayMs` 进入配置往返。
- 多账号 CLI:`account list / add / enable / disable / remove`,每账号独立 profile + 端口。
- 事件去重:迁移 `003` 给 `events(ts,event,payload)` 建唯一索引;旧数据导入保留原始时间戳,
  重复导入不再产生重复行(修掉了面板里同一事件重复三四次的问题)。
- 修复:重复导入旧数据会把 `accounts.enabled` 重置成旧 `config.json` 的值,等于偷偷把暂停开关打开了。
  现在 `enabled` 只在新账号创建时初始化,导入不再覆盖。


## 0.4.0 — 2026-11-24

- `npm run verify`:15 项冒烟检查(环境/表结构/账号/时段/池子/排班/4 个 HTTP 接口),
  面板用临时端口启动,不影响正在跑的服务。当前 14/14 通过。
- `npm run backup`:`VACUUM INTO` 导出一致性快照到 `data/backups/`,并回读校验表数与发送数。
- 面板新增「安全模式」:一键把每天条数改成 6–8、间隔 ≥15 分钟,用于风控收紧时降载。
- `dashboard.startServer` 支持 `port: 0`,方便测试时随机端口启动。


## 0.3.0 — 2026-11-24

- 面板新增控制条:**暂停 / 继续 / 重启服务**,直接改 `accounts.enabled` 并重启 launchd 服务。
- 面板新增服务状态:`/api/status` 返回调度进程状态 + 浏览器窗口状态(是否停在验证页)。
- 人机验证:`/state` 增加 `challenge` 字段,`sendOne` 检测到验证页直接返回 `captcha` 错误,
  记录 `captcha-blocked` 并停手,不再盲重试。
- 时刻表支持三种状态:已发(绿)、失败(红)、待发(灰)。
- `src/service.js`:launchd / systemd 的查询与重启封装,非 macOS/Linux 降级为提示。
- 修复 `/api/control` 请求体解析(`for of` → `for await`)。
- 文档:README 增加控制说明,`docs/incidents.md` 记录人机验证事件。


## 0.2.0 — 2026-11-24

**切换上线**:launchd 任务从旧脚本(`com.dsh.douyin-forward`)切到新程序
(`com.dsh.douyin-forwarder` → `src/index.js schedule`),旧 plist 保留可回滚。

新增/变更:

- `failed_json`:每个时刻记录失败状态,失败后不再无限重试(迁移 `002`)。
- 唤醒策略:机器睡过晨间时段后不再整日跳过,而是从当前时刻开始排剩余时段;
  只有距窗口结束不足 45 分钟才放弃当天。
- 补发保护:唤醒后发现某时刻已过去 25 分钟以上,记为 `slot-missed` 跳过,避免连发。
- `npm run doctor`:Node / node:sqlite / 数据目录 / playwright / 浏览器 / 端口 / 账号 七项自检。
- 选片池 20 个,每次随机扫描其中 6 个(可在面板逐项开关)。
- 文档:`docs/cutover.md`、`docs/incidents.md`、`docs/daemon.md`。

## 0.1.0 — 2026-11-23

- 从 `browser-test/` 的单机脚本抽成独立程序:SQLite 存储、迁移系统、repos 层、
  纯函数排班、CLI、DB 驱动的面板、旧数据导入器、17 个单测。
- 端到端 `send-once --dry` 在真实账号上跑通(选片 → 打开 → 分享面板 → 精确命中好友)。
