// 入口：API + 实时通知（SSE）+ 托管前端构建产物。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { room, onChange, requireWritableRoom, DATA_DIR } from './store.ts';
import { HttpError, sendJson, readBody, readJson } from './http.ts';
import { login, register, logout, joinRoom, requireAccount, requireMember, changePin, SESSION_COOKIE } from './auth.ts';
import { archiveRoom, createRoom, listRooms, memberIds, restoreRoom, updateRoom } from './room.ts';
import { obj } from './input.ts';
import { computeLedger } from '../shared/money.ts';
import * as photos from './photos.ts';
import { rotatedPhoto, thumbnail, THUMB_VERSION } from './thumbnails.ts';
import { startRates } from './rates.ts';
import * as plans from './plans.ts';
import * as money from './expenses.ts';
import * as attachments from './attachments.ts';

const PORT = Number(process.env.PORT ?? 8787);
const DIST = path.resolve(import.meta.dirname, '..', 'dist');
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

function serveStatic(urlPath: string, res: http.ServerResponse): void {
  const rel = path.normalize(decodeURIComponent(urlPath)).replace(/^([/\\])+/, '');
  let file = path.join(DIST, rel);
  // 前端用它判断有没有新版本（src/useUpdateCheck.ts）。找不到时返回 404，不能退回首页，否则前端会读到一份 HTML。
  if (rel === 'version.json' && !fs.existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end('not found');
    return;
  }
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(DIST, 'index.html'); // 单页应用：未知路径都回到首页
  }
  if (!fs.existsSync(file)) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('前端还没构建，请先运行 npm run build');
    return;
  }
  const ext = path.extname(file);
  const hashed = file.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : rel === 'version.json' ? 'no-store' : 'no-cache',
  });
  fs.createReadStream(file).pipe(res);
}

function setSessionCookie(req: http.IncomingMessage, res: http.ServerResponse, token: string, maxAge: number): void {
  const secure = req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === '1';
  res.setHeader('set-cookie',
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}

/** 实时通知：有变化时只推送新版本号，客户端收到后重新拉取快照。 */
function openEvents(req: http.IncomingMessage, res: http.ServerResponse, roomId: string): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no',
  });
  res.write(`data: ${room(roomId).version}\n\n`);
  const write = (event: string) => {
    try {
      requireMember(req, roomId);
    } catch {
      res.end();
      return;
    }
    res.write(event);
  };
  const off = onChange(roomId, (v) => write(`data: ${v}\n\n`));
  const ping = setInterval(() => write(': ping\n\n'), 25_000);
  res.once('close', () => { off(); clearInterval(ping); });
}

/** 房间内这些路径的第二段是资源 ID，例如 "PUT /plans/:id"。 */
const WITH_ID = new Set(['photos', 'notes', 'plans', 'expenses', 'repayments']);
const OK = { ok: true };

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  const method = req.method ?? 'GET';
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // 去掉 "api"
  switch (`${method} /${parts.join('/')}`) {
    case 'POST /login': {
      const { token, account } = login(obj(await readJson(req)));
      setSessionCookie(req, res, token, 60 * 60 * 24 * 180);
      return sendJson(res, 200, account);
    }
    case 'POST /register': {
      const { token, account, roomId } = register(req, obj(await readJson(req)));
      setSessionCookie(req, res, token, 60 * 60 * 24 * 180);
      return sendJson(res, 200, { account, roomId });
    }
    case 'POST /logout':
      logout(req);
      setSessionCookie(req, res, '', 0);
      return sendJson(res, 200, OK);
    case 'GET /me':
      return sendJson(res, 200, requireAccount(req));
    case 'POST /me/pin':
      changePin(requireAccount(req), obj(await readJson(req)));
      return sendJson(res, 200, OK);
    case 'GET /rooms':
      return sendJson(res, 200, listRooms(requireAccount(req).id));
    case 'POST /rooms':
      return sendJson(res, 200, createRoom(requireAccount(req).id, obj(await readJson(req))));
    case 'POST /rooms/join':
      return sendJson(res, 200, joinRoom(req, requireAccount(req), obj(await readJson(req)).code));
  }
  if (parts[0] === 'rooms' && parts[1]) {
    return handleRoomApi(req, res, url, method, parts[1], parts.slice(2));
  }
  throw new HttpError(404, 'not_found', '接口不存在');
}

async function readRoomJson(req: http.IncomingMessage, roomId: string): Promise<Record<string, unknown>> {
  const body = obj(await readJson(req));
  requireWritableRoom(roomId);
  return body;
}

async function serveImage(
  req: http.IncomingMessage, res: http.ServerResponse, roomId: string,
  resolveOriginal: () => { file: string; rotation: number }, preview: boolean, sensitiveOriginal = false,
): Promise<void> {
  const { file: original, rotation } = resolveOriginal();
  if (!fs.existsSync(original)) throw new HttpError(404, 'not_found', '图片不存在');
  const full = rotation ? await rotatedPhoto(original, rotation) : original;
  const file = preview ? await thumbnail(full) : full;
  if (preview || rotation) {
    if (res.destroyed) return;
    // 等待缩放期间可能已退出登录、删除照片或更换小票。304 同样需要校验。
    requireMember(req, roomId);
    const current = resolveOriginal();
    if (current.file !== original || current.rotation !== rotation) throw new HttpError(404, 'not_found', '图片已更换');
  }
  const etag = '"' + path.basename(original, '.jpg') + '-' + rotation + '-' + (file === full ? 'original' : THUMB_VERSION) + '"';
  const canCache = !sensitiveOriginal || file !== full;
  const headers = canCache
    ? { 'cache-control': 'private, no-cache', etag, vary: 'Cookie' }
    : { 'cache-control': 'private, no-store' };
  const tags = req.headers['if-none-match']?.split(',').map(t => t.trim().replace(/^W\//, ''));
  if (canCache && (tags?.includes(etag) || tags?.includes('*'))) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, {
    ...headers, 'content-type': 'image/jpeg', 'content-length': fs.statSync(file).size,
    'x-content-type-options': 'nosniff',
  });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

async function handleRoomApi(
  req: http.IncomingMessage, res: http.ServerResponse, url: URL, method: string, roomId: string, parts: string[],
): Promise<void> {
  const me = requireMember(req, roomId);
  const key = `${method} /${parts.map((p, i) => (i === 1 && WITH_ID.has(parts[0]) ? ':id' : p)).join('/')}`;
  const pid = parts[1] ?? '';
  if (key === 'POST /archive') {
    const body = obj(await readJson(req));
    return sendJson(res, 200, archiveRoom(roomId, me.id, body, () => {
      const ledger = computeLedger(money.listExpenses(roomId), money.listRepayments(roomId), memberIds(roomId));
      return Object.values(ledger.balances).some((balance) => balance !== 0);
    }));
  }
  if (key === 'POST /restore') return sendJson(res, 200, restoreRoom(roomId, me.id));
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') requireWritableRoom(roomId);
  const entryKind = parts[0];
  if (parts.length === 3 && parts[2] === 'attachment' && (entryKind === 'expenses' || entryKind === 'repayments')) {
    if (method === 'GET') {
      const version = url.searchParams.get('v');
      return serveImage(req, res, roomId, () => ({ file: attachments.requireAttachment(roomId, entryKind, pid, version, me.id), rotation: 0 }),
        url.searchParams.get('size') === 'thumb', true);
    }
    if (method === 'PUT') {
      const body = await readBody(req, MAX_PHOTO_BYTES);
      return sendJson(res, 200, attachments.saveAttachment(
        roomId, entryKind, pid, me.id, url.searchParams.get('id'), url.searchParams.get('base'), body,
      ));
    }
    if (method === 'DELETE') {
      attachments.deleteAttachment(roomId, entryKind, pid, me.id, url.searchParams.get('id'));
      return sendJson(res, 200, OK);
    }
  }
  switch (key) {
    case 'GET /snapshot':
      return sendJson(res, 200, photos.snapshot(roomId, me));
    case 'GET /events':
      return openEvents(req, res, roomId);
    case 'PUT /':
      return sendJson(res, 200, updateRoom(roomId, await readRoomJson(req, roomId), me.id));
    case 'PUT /photos/:id': {
      const body = await readBody(req, MAX_PHOTO_BYTES);
      requireWritableRoom(roomId);
      const w = Number(url.searchParams.get('w')), h = Number(url.searchParams.get('h'));
      return sendJson(res, 200, photos.savePhoto(roomId, me, pid, body, w, h, url.searchParams.get('t')));
    }
    case 'GET /photos/:id':
      return serveImage(req, res, roomId, () => photos.requireReadablePhoto(roomId, pid),
        url.searchParams.get('size') === 'thumb');
    case 'POST /photos/:id/rotate': {
      const b = await readRoomJson(req, roomId);
      return sendJson(res, 200, await photos.rotatePhoto(roomId, me, pid, b.rotation));
    }
    case 'DELETE /photos/:id':
      photos.deletePhoto(roomId, me, pid);
      return sendJson(res, 200, { ok: true });
    case 'POST /photos/:id/notes': {
      const b = await readRoomJson(req, roomId);
      return sendJson(res, 200, photos.addNote(roomId, me, pid, String(b.id ?? ''), b.text));
    }
    case 'POST /photos/:id/location': {
      const b = await readRoomJson(req, roomId);
      return sendJson(res, 200, photos.setLocation(roomId, me, pid, b.location, b.baseVersion));
    }
    case 'POST /photos/:id/tags': {
      const b = await readRoomJson(req, roomId);
      return sendJson(res, 200, photos.addTag(roomId, me, pid, b.text));
    }
    case 'POST /photos/:id/tags/remove': {
      const b = await readRoomJson(req, roomId);
      return sendJson(res, 200, photos.removeTag(roomId, pid, b.text));
    }
    case 'DELETE /notes/:id':
      photos.deleteNote(roomId, me, pid);
      return sendJson(res, 200, OK);

    // 行程
    case 'POST /plans':
      return sendJson(res, 200, plans.createPlan(roomId, me, await readRoomJson(req, roomId)));
    case 'PUT /plans/:id':
      return sendJson(res, 200, plans.updatePlan(roomId, me, pid, await readRoomJson(req, roomId)));
    case 'DELETE /plans/:id':
      plans.deletePlan(roomId, me, pid);
      return sendJson(res, 200, OK);

    // 账本
    case 'POST /expenses':
      return sendJson(res, 200, money.createExpense(roomId, me, await readRoomJson(req, roomId)));
    case 'PUT /expenses/:id':
      return sendJson(res, 200, money.updateExpense(roomId, me, pid, await readRoomJson(req, roomId)));
    case 'DELETE /expenses/:id':
      money.voidExpense(roomId, me, pid);
      return sendJson(res, 200, OK);
    case 'POST /repayments':
      return sendJson(res, 200, money.createRepayment(roomId, me, await readRoomJson(req, roomId)));
    case 'DELETE /repayments/:id':
      money.undoRepayment(roomId, pid, me.id);
      return sendJson(res, 200, OK);
  }
  throw new HttpError(404, 'not_found', '接口不存在');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(url.pathname, res);
  } catch (err) {
    if (err instanceof HttpError) {
      if (!res.headersSent) sendJson(res, err.status, { error: err.message, code: err.code, current: err.current });
    } else {
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: '服务器出错了', code: 'bad_request' });
    }
  }
});

// 不设 HOST 时监听所有网卡，方便局域网测试；服务器上设 HOST=127.0.0.1，只让 Caddy 从本机转发进来。
const HOST = process.env.HOST;

server.listen({ port: PORT, host: HOST }, () => {
  startRates();
  const address = server.address();
  const port = address && typeof address !== 'string' ? address.port : PORT;
  console.log(`本机: http://localhost:${port}`);
  if (!HOST || HOST === '0.0.0.0') {
    const lan = Object.values(os.networkInterfaces()).flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i!.address}:${port}`);
    for (const u of lan) console.log(`局域网: ${u}`);
  }
  console.log(`数据目录: ${DATA_DIR}`);
});
