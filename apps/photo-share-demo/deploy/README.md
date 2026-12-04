# 部署到云服务器

目标：拿到一个 `https://你的域名` 地址，电脑关机后两部手机照样能用，iPhone 可以正常添加到桌面。

整体结构：一台 Ubuntu 云服务器上，Caddy 负责 HTTPS 证书并把请求转给本机 8787 端口的 Node 服务。照片和数据库存在服务器的 `/var/lib/photo-share`，和代码分开放，更新代码不会动到数据。

## 1. 你需要准备的（要本人注册和付款）

1. **一台云服务器**
   - 地域选**香港**或**日本（东京）**。这两个地方的服务器绑定域名不需要备案；中国大陆的服务器需要备案，要花几周。
   - 系统选 **Ubuntu 22.04 或 24.04**。
   - 配置选最低档就够了，比如 2 核 2G、40G 硬盘。两个人用，几千张压缩后的照片大约占几个 G。
   - 腾讯云轻量应用服务器、阿里云轻量应用服务器都可以，价格以官网为准。
2. **一个域名**
   - 在买服务器的同一家云平台买最省事，`.com`、`.top` 之类都行，一年几十元。
   - 买好后添加一条 **A 记录**：主机记录填 `trip`（或者你喜欢的前缀），记录值填服务器的公网 IP。之后的地址就是 `https://trip.你的域名`。
3. **在云控制台的防火墙里放行 80 和 443 端口**。22 端口（SSH）一般默认已经开了。Caddy 申请 HTTPS 证书要用到 80 端口。

准备好后，把**服务器公网 IP、登录用户名（腾讯云 Ubuntu 一般是 `ubuntu`）和域名**告诉我。登录密码或密钥不要发给我。

## 2. 初始化服务器（只做一次）

在你的 Windows 电脑上打开 PowerShell，进入本目录：

```powershell
cd "C:\Users\35552\Desktop\trae projects\shuaqi\apps\photo-share-demo"
```

把初始化脚本传到服务器，再登录上去运行：

```powershell
scp deploy\server-setup.sh ubuntu@服务器IP:/tmp/
ssh ubuntu@服务器IP
```

登录进服务器后运行：

```sh
sudo bash /tmp/server-setup.sh trip.你的域名
exit
```

脚本会安装 Node.js 24 和 Caddy，创建服务和 HTTPS 配置，大约需要几分钟。

## 3. 上传代码并启动

升级现有内测服务之前，先备份 `/var/lib/photo-share`，其中包括数据库、相册照片和账本附件。先在服务器上用 `sudo systemctl edit photo-share` 为内测服务添加配置：

```ini
[Service]
EnvironmentFile=/etc/photo-share.env
```

用 `sudoedit /etc/photo-share.env` 写入 `BETA_ACCESS_CODE=你生成的内测码`，并用 `sudo chmod 600 /etc/photo-share.env` 限制文件权限。按内测范围分享这个码。现有账号可以照常登录，也可以由房主发房间码邀请新成员。

回到你电脑的 PowerShell，还是在本目录下运行：

```powershell
powershell -ExecutionPolicy Bypass -File deploy\upload.ps1 -Server ubuntu@服务器IP
```

脚本会在本机构建前端，把代码和锁文件打包传上去。服务器需要能访问 npm 仓库，在新目录安装生产依赖并以 `trip` 身份检查 `sharp` 能否加载。检查通过后才替换旧版本并重启服务。最后会打印服务状态。房主可在未满员的旅行本设置中查看邀请码。

以后改了代码，只需要重新运行这一条命令。上一版代码会留在服务器的 `/opt/photo-share/app.old`。

上传后，手机上重新打开的页面直接就是新版本。已经开着的页面（包括添加到桌面后挂在后台的），会在回到前台、网络恢复时，或者开着的时候每 10 分钟检查一次，发现新版本就在顶部显示"有新版本，点一下更新"。不会自动刷新，免得打断正在写的备注。

## 4. 验收

首次启动会自动升级 SQLite 到第 7 版。从第 5 版及更早版本升级时，第 6 步会一次性把已有房间（含已归档房间）的默认币种统一为人民币，保留历史账单、分摊和固定汇率。第 7 步记录照片旋转角度，旧图默认 0 度，原文件保持不变。升级后若要回退到不支持多币种的旧程序，须先保留最新数据副本，并核对升级后新增的账目。直接回退程序无法正确解释新账。恢复升级前备份会丢失之后的写入。

服务器启动时和此后每 6 小时读取一次[欧洲央行公开参考汇率](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml)，不上传任何账目。只使用完整有效的报价。网络不可用时读取数据目录的 `ecb-daily.xml` 或内置的 2026-12-02 参考价，页面显示报价日期。可设置 `FX_OFFLINE=1` 关闭联网更新。

1. 手机浏览器打开 `https://trip.你的域名`。用内测码注册后创建旅行本，再用旅行本邀请码在另一部手机注册并加入。测试现有账号时，直接用原昵称和 PIN 登录。
2. iPhone 用 Safari 打开，点分享按钮，选"添加到主屏幕"。小米用实际使用的浏览器，在菜单里找"添加到桌面"或"安装应用"。
3. 两部手机各验证一遍照片同步、多人记账和已归档旅行本的回看。关掉开发电脑后重新打开，确认照片和备注仍能读取。
4. 打开有旧照片的相册，确认列表请求带有 `?size=thumb`，点开后才请求原图。缩略图在首次查看时生成，缓存在 `/var/lib/photo-share/thumbnails/`，恢复备份时可以从原图重新生成。用上传者账号旋转一张测试照片，核对缩略图、大图和其他成员看到的方向一致。
5. 试记人民币实付 462.38 元，选「自定义」并按日元输入 5000、3000、2000，三人应分别承担 231.19、138.71、92.48 元。回看旧账，确认原分摊和图片仍在。

## 常用操作

以下命令在 SSH 登录服务器后运行。

| 要做什么 | 命令 |
| --- | --- |
| 看服务状态 | `sudo systemctl status photo-share` |
| 看最近的日志 | `sudo journalctl -u photo-share -n 100` |
| 重启服务 | `sudo systemctl restart photo-share` |
| 备份整个数据目录到当前目录 | `sudo systemctl stop photo-share && sudo tar -czf ~/trip-backup-$(date +%F).tgz -C /var/lib photo-share; sudo systemctl start photo-share` |
| 只备份数据库（不用停服务） | `cd /opt/photo-share/app && sudo -u trip DATA_DIR=/var/lib/photo-share node server/backup.ts` |
| 回退到上一版代码 | `cd /opt/photo-share && sudo mv app app.bad && sudo mv app.old app && sudo systemctl restart photo-share` |

备份文件可以在你的电脑上用 `scp ubuntu@服务器IP:~/trip-backup-日期.tgz .` 下载下来。服务器硬盘坏了或者误删，照片只能靠这个找回，旅行期间建议隔几天下载一次。

打包整个目录前要先停服务：数据库正在写的内容可能还在 `trip.db-wal` 里，运行中直接打包，拿到的副本可能不完整。只备份数据库的那条命令会生成 `/var/lib/photo-share/backups/trip-时间.db`，用的是数据库自己的备份方式，不用停服务。

**看服务器上的数据**：先在服务器上运行上面"只备份数据库"那条命令，再在你的电脑上用 `scp ubuntu@服务器IP:/var/lib/photo-share/backups/trip-时间.db .` 下载，用 VS Code 的 SQLite Viewer 打开。不要直接打开或修改服务器上正在用的 `trip.db`。

**从 db.json 升级到 SQLite**：新代码第一次启动时，会把 `/var/lib/photo-share/db.json` 导入新建的 `trip.db`。`db.json` 留在原处不动，新代码之后不会再读它。升级前先用上面第一条命令做一次完整备份。

**数据结构升级后的回退**：线上回退前先备份当前数据，再在独立目录用拟回退版本和对应备份验证。SQLite 单房版只处理最早的一间，且无法执行归档保护。账本图片也需要支持附件的版本读取。恢复升级前的备份时，以备份时间为准，之后产生的记录需要另行保留。

## 打不开的时候

- **浏览器提示连接失败**：在电脑上运行 `ping trip.你的域名`，看显示的 IP 是不是服务器的。刚加的 A 记录可能要几分钟到半小时才生效。
- **提示证书错误，或者一直在加载**：检查云控制台防火墙有没有放行 80 和 443。然后在服务器上运行 `sudo journalctl -u caddy -n 50`，看证书申请是否失败。
- **显示"前端还没构建"**：重新运行第 3 步的上传命令。
- **服务一直重启**：运行 `sudo journalctl -u photo-share -n 50` 看报错，把输出发给我。
