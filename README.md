# shuaqi

这个仓库目前包含两部分内容：

1. **双人旅行手账 App 的产品设计文档**：需求、方案和分阶段计划。
2. **旅行本内测版**：创建或加入旅行本，共同行程、相册和账本，旅行结束后归档回看。每间 1–4 人，每个账号可同时拥有 3 本进行中的自建旅行本。支出和还款各可附一张小票或截图，归档后仍可查看。

## 目录

| 路径 | 内容 |
| --- | --- |
| [docs/travel-journal-blueprint-v0.2.md](docs/travel-journal-blueprint-v0.2.md) | 早期双人旅行手账蓝图，包含权限、记账与 AA 规则和分阶段计划 |
| [docs/pwa-photo-sharing-mvp-v0.1.md](docs/pwa-photo-sharing-mvp-v0.1.md) | 第一个验证版本（PWA 照片共享）的功能和两部真机的验收步骤 |
| [apps/photo-share-demo/](apps/photo-share-demo/) | 旅行本内测版：React + Vite 前端，Node 标准库后端 |
| [tmp/topbar-wireframe.html](tmp/topbar-wireframe.html) | 首页、行程、相册、账本的可点击线框（2026-11-05 确认），用浏览器直接打开 |
| [tmp/](tmp/) | 其余是旧原型的中间文件，可以忽略 |

## 产品文档阅读顺序

先读 [蓝图 v0.2](docs/travel-journal-blueprint-v0.2.md) 了解最初的双人旅行手账设计。H5 内测版沿用行程、相册和 AA 账本，把共享扩展到多个旅行本和每间最多 4 人。

再读 [PWA 照片共享验证版](docs/pwa-photo-sharing-mvp-v0.1.md)：两台手机各自登录同一个旅行本，上传照片并补充备注、地点和标签，在另一端看到更新。

文档中标为“建议”的部分还没有定稿。

## 运行旅行本内测版

需要 Node.js 22.18 或更高版本（服务端直接运行 `.ts` 文件）。

```powershell
cd apps/photo-share-demo
npm install
npm run build   # 构建前端，改了前端代码后要重新运行
$env:BETA_ACCESS_CODE = '换成自己选的内测码'
npm start       # 启动服务，默认端口 8787
```

- 终端会打印本机和局域网地址。电脑打开 `http://localhost:8787`，同一 Wi-Fi 下的手机打开局域网地址。
- 第一次注册时填写昵称和自己设置的 4–8 位数字 PIN，再选择使用内测码或房主提供的旅行本邀请码。以后用昵称和 PIN 登录，进入「我的旅行本」。现有账号可直接登录。
- 数据保存在 `apps/photo-share-demo/data/`。`trip.db` 保存账号、房间和旅行数据，`photos/` 保存相册照片，`ledger-attachments/` 保存账本附件。验收时可用 `DATA_DIR` 环境变量指定独立测试目录。
- 查看数据库：在 VS Code 里装 **SQLite Viewer** 插件，然后在左侧文件列表点开 `data/trip.db`。旁边的 `trip.db-wal`、`trip.db-shm` 是数据库运行时的临时文件，不要单独删。
- `npm run backup` 在 `data/backups/` 生成一份 SQLite 副本，服务运行时也能用。需要完整备份时，另外备份相册和账本附件文件。
- 以前的 `db.json`：启动时若 SQLite 还没有房间，会导入这份旧文件。已有旅行本随 SQLite 直接升级。
- 开发时可以分开运行：`npm run server` 启动后端，`npm run dev` 启动 Vite（端口 5173，`/api` 转发到 8787）。
- 部署到云服务器的步骤见 [deploy/README.md](apps/photo-share-demo/deploy/README.md)。
- 运行 `npm test` 可在临时目录验证内测注册、多房间、多人账本和旧库迁移。

## 注意

- `tmp/build-journal-prototype.py` 写死了本机路径，而且依赖已删除的旅行图片素材，现在运行不了。
