# shuaqi

这个仓库目前包含两部分内容：

1. **双人旅行手账 App 的产品设计文档**：需求、方案和分阶段计划。
2. **照片共享验证版 demo**：两人登录同一个旅行本，上传照片并补充备注、地点和标签。已在局域网用两部真机测试通过，并已部署到云服务器（目前是 http，HTTPS 等域名审核通过后再开）。

## 目录

| 路径 | 内容 |
| --- | --- |
| [docs/travel-journal-blueprint-v0.2.md](docs/travel-journal-blueprint-v0.2.md) | 当前版本的产品与开发蓝图：功能范围、权限、记账与 AA 规则、架构、分阶段计划 |
| [docs/pwa-photo-sharing-mvp-v0.1.md](docs/pwa-photo-sharing-mvp-v0.1.md) | 第一个验证版本（PWA 照片共享）的功能和两部真机的验收步骤 |
| [apps/photo-share-demo/](apps/photo-share-demo/) | 照片共享 demo：React + Vite 前端，Node 标准库后端 |
| [tmp/topbar-wireframe.html](tmp/topbar-wireframe.html) | 首页、行程、相册、账本的可点击线框（2026-11-05 确认），用浏览器直接打开 |
| [tmp/](tmp/) | 其余是旧原型的中间文件，可以忽略 |

## 产品文档阅读顺序

先读 [蓝图 v0.2](docs/travel-journal-blueprint-v0.2.md) 了解整体方向。已确认的事项：两人使用（小米 15 + iPhone），以 PWA 网页 App 运行，数据存在云端，v1 包含手账、行程、记账和 AA。

再读 [PWA 照片共享验证版](docs/pwa-photo-sharing-mvp-v0.1.md)：两台手机各自登录同一个旅行本，上传照片并补充备注、地点和标签，在另一端看到更新。

文档中标为“建议”的部分还没有定稿。

## 运行照片共享 demo

需要 Node.js 22.18 或更高版本（服务端直接运行 `.ts` 文件）。

```sh
cd apps/photo-share-demo
npm install
npm run build   # 构建前端，改了前端代码后要重新运行
npm start       # 启动服务，默认端口 8787
```

- 终端会打印本机地址、局域网地址和邀请码。电脑打开 `http://localhost:8787`，同一 Wi-Fi 下的手机打开局域网地址。
- 第一次进入：填昵称，自己设 4–8 位数字 PIN，再填邀请码。以后只填昵称和 PIN。一个旅行本最多两人。
- 数据保存在 `apps/photo-share-demo/data/`：`trip.db` 是 SQLite 数据库，存账号、房间、照片信息、备注、地点和标签；`photos/` 存照片文件。这个目录不进 git，删掉它就是清空房间，邀请码也会重新生成。
- 查看数据库：在 VS Code 里装 **SQLite Viewer** 插件，然后在左侧文件列表点开 `data/trip.db`。旁边的 `trip.db-wal`、`trip.db-shm` 是数据库运行时的临时文件，不要单独删。
- 备份数据库：`npm run backup`，会在 `data/backups/` 里生成一份带时间的副本。服务运行时也可以用。
- 以前的 `db.json`：新版本第一次启动时会自动导入数据库。文件留在原处，之后不会再读它，确认新版本没问题后可以删掉。
- 开发时可以分开运行：`npm run server` 启动后端，`npm run dev` 启动 Vite（端口 5173，`/api` 转发到 8787）。
- 部署到云服务器的步骤见 [deploy/README.md](apps/photo-share-demo/deploy/README.md)。

## 注意

- `tmp/build-journal-prototype.py` 写死了本机路径，而且依赖已删除的旅行图片素材，现在运行不了。
