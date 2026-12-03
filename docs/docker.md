# Docker 部署

Compose 启动一个应用容器，运行 Web 面板、每个账号的调度进程、会话刷新和登录浏览器。应用默认使用 SQLite，也可继续连接现有 MySQL 或 PostgreSQL。`/data` 保存配置、会话和浏览器目录。

## 启动

在 `compose.yaml` 所在目录配置 `.env`，将示例密码替换成自己的密码。

```dotenv
DASH_USERNAME=admin
DASH_PASSWORD=替换成自己的长密码
TZ=Asia/Shanghai
```

也可用 `DASH_PASSWORD_FILE=/data/dashboard-password` 读取数据卷里的密码文件。两种密码配置选用一种。

```bash
docker compose pull app
docker compose up -d --no-build
docker compose ps
```

使用浏览器打开 `http://127.0.0.1:9400` 并输入面板用户名和密码。`DOCKER_HOST_PORT` 可调整宿主机端口。如需直接启用 HTTPS，可将证书放入数据卷并在 `.env` 中配置 `DASH_TLS_CERT` 与 `DASH_TLS_KEY`（如 `/data/certs/fullchain.pem` 与 `/data/certs/privkey.pem`，可选 `DASH_TLS_CA` / `DASH_TLS_PASSPHRASE`），浏览器改用 `https://` 访问；也可通过 SSH 隧道或带 HTTPS 且支持 WebSocket 的反向代理访问，代理需保留请求的 `Host`。浏览器、VNC 和控制端口均在容器内部，noVNC 通过面板同源访问。

可以用 `docker compose up -d --build` 从源码构建，或通过 `DOCKER_IMAGE` 指定要运行的镜像标签。应用进程以 UID/GID `1000` 运行；使用宿主机目录挂载时，该用户需要对目录有读写权限。

## 迁移现有账号

1. 备份现有数据库和桌面版正在使用的数据目录，再退出桌面应用或停止旧的常驻进程，避免两个调度实例同时发送和标记已读。
2. 如果使用 MySQL 或 PostgreSQL，把实际数据目录中的 `database.json`、`ai.json`、`api-sessions/` 和 `shots/` 按需复制到新的持久化目录，再将 `.env` 的 `DOCKER_DATA_SOURCE` 指向该目录。保持数据库连接指向原有库，并检查容器对数据库主机的网络访问。使用 SQLite 时，可先在旧数据上用 `npm run backup` 创建一致性快照，再将快照复制为新数据目录里的 `app.db`。
3. 启动后先在账户页核对账号、好友、排班和发送历史。已有有效会话可以用来验证，浏览器登录态建议在容器内重新扫码建立。账号确认后再开启发送。

`database.json`、`ai.json`、会话文件和浏览器目录可能含凭据。它们保存在数据卷中，镜像只包含应用文件。迁移时使用新的数据目录，避开桌面版留下的 PID 文件和浏览器锁。

纯 API 会话（Cookie 与发送模板）会自动按抖音 UID 持久化到当前数据库的 `api_sessions` 表中（兼容 SQLite / MySQL / PostgreSQL）。若使用外部 MySQL 或 PostgreSQL，并把 `DB_DRIVER` / `DB_HOST`（或 `DB_URL`）配置在 `.env` 中，后续更新或重建容器会自动从数据库按 UID 恢复 Cookie，并在刷新时自动回灌到新浏览器目录，不再因容器重建丢失登录态。可通过环境变量 `SESSION_ENCRYPTION_KEY` 为入库会话启用 AES-256-GCM 加密。

## 扫码、重登和续期

账户页的「扫码添加账户」和「重新登录」都会打开登录工作区。用抖音 App 扫码，遇到人工验证时点「打开验证画面」。保存时会核对抖音 UID，再生成当前视频来源需要的发送会话。首次为旧记录绑定 UID 且旧会话无法用于核对时，面板会显示 UID 供确认。扫码对象与已绑定 UID 不符时，旧会话会保留。

后台每 5 分钟检查会话，默认在本地会话有效期的最后 2 小时尝试刷新。正常调度使用已经保存的会话。登录失效或遇到人工验证时，账户页会提示重新登录。导出发送模板需要抖音账号至少有一位可分享的好友。

## 构建与排查

指定分支的 GitHub Actions 会分别构建和验证 Linux AMD64、ARM64 镜像，然后以 `package.json` 中的版本号发布到 Docker Hub。Compose 默认使用 `alonemanxiao/douyin-forwarder:0.32.23`，也可在 `.env` 中用 `DOCKER_IMAGE` 指定其他版本。

```bash
docker compose logs --tail=100 app
docker compose exec app ls /data/logs
```

容器编排状态通过 `/healthz` 检查。抖音账号是否可用请在面板中查看。真实账号的首次验收应覆盖扫码、会话导出、容器重启后复用、自动续期和重新登录。
