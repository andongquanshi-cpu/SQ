import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { MIGRATIONS } from '../server/schema.ts';
import { parseReference } from '../server/rates.ts';
import type { Account, ApiError, Expense, LedgerAttachment, LedgerEntryKind, Repayment, RoomSummary, TripSnapshot } from '../shared/types.ts';
import { suggestRepayments } from '../shared/money.ts';
import { imageForDecode, readTakenAt } from '../src/exif.ts';
import { orientationTransform } from '../src/image.ts';

const beta = 'beta-test-fixture';
const pin = '2468';
const jpeg = Buffer.from([255, 216, 255, 224, 0, 0, 255, 217]);
const id = () => randomBytes(16).toString('hex');
const roomPath = (roomId: string, resource = '') => '/api/rooms/' + roomId + resource;
const attachmentPath = (roomId: string, kind: LedgerEntryKind, entryId: string) =>
  roomPath(roomId, '/' + kind + '/' + entryId + '/attachment');

interface TestData {
  data: string;
  stop?: () => Promise<void>;
}

function testData(t: TestContext): TestData {
  const fixture: TestData = { data: mkdtempSync(path.join(tmpdir(), 'travel-rooms-test-')) };
  t.after(async () => {
    await fixture.stop?.();
    rmSync(fixture.data, { recursive: true, force: true, maxRetries: 3 });
  });
  return fixture;
}

async function startServer(fixture: TestData): Promise<string> {
  const child = spawn(process.execPath, ['server/main.ts'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, DATA_DIR: fixture.data, HOST: '127.0.0.1', PORT: '0', BETA_ACCESS_CODE: beta, FX_OFFLINE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  fixture.stop = async () => { child.kill(); await closed; };
  return new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error('测试服务启动超时\n' + output)), 8000);
    const onOutput = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/http:\/\/localhost:([1-9]\d*)/);
      if (match) {
        clearTimeout(timeout);
        resolve('http://127.0.0.1:' + match[1]);
      }
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    void closed.then(() => { clearTimeout(timeout); reject(new Error('测试服务退出\n' + output)); });
  });
}

class Client {
  url: string;
  cookie: string;

  constructor(url: string, cookie = '') {
    this.url = url;
    this.cookie = cookie;
  }

  request(method: string, endpoint: string, body?: BodyInit, contentType?: string): Promise<Response> {
    return fetch(this.url + endpoint, {
      method,
      headers: { cookie: this.cookie, ...(contentType && { 'content-type': contentType }) },
      body,
      signal: AbortSignal.timeout(4000),
    });
  }

  async send<T = unknown>(method: string, endpoint: string, body?: object, status = 200): Promise<T> {
    const res = await this.request(method, endpoint, body && JSON.stringify(body), body && 'application/json');
    const result = await res.json();
    assert.equal(res.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(result));
    const cookie = res.headers.get('set-cookie');
    if (cookie) this.cookie = cookie.split(';')[0];
    return result as T;
  }

  register(name: string, access: 'beta' | 'room' = 'beta', code = beta, status = 200) {
    return this.send<{ account: Account; roomId: string | null }>('POST', '/api/register', { name, pin, access, code }, status);
  }

  create(name: string, capacity: number, status = 200) {
    return this.send<RoomSummary>('POST', '/api/rooms', { id: id(), name, capacity }, status);
  }

  snapshot(roomId: string) {
    return this.send<TripSnapshot>('GET', roomPath(roomId, '/snapshot'));
  }

  async invite(roomId: string): Promise<string> {
    const snapshot = await this.snapshot(roomId);
    assert.ok(snapshot.trip.inviteCode);
    return snapshot.trip.inviteCode;
  }

  async uploadAttachment(endpoint: string, imageId: string, base = '', status = 200, body = jpeg): Promise<LedgerAttachment> {
    const query = new URLSearchParams({ id: imageId, base });
    const res = await this.request('PUT', endpoint + '?' + query, body, 'image/jpeg');
    const result = await res.json();
    assert.equal(res.status, status, '上传图片备注 ' + JSON.stringify(result));
    return result as LedgerAttachment;
  }

  async readAttachment(endpoint: string): Promise<Buffer> {
    const res = await this.request('GET', endpoint);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    return Buffer.from(await res.arrayBuffer());
  }
}

function readWithTag(client: Client, endpoint: string, etag: string) {
  return fetch(client.url + endpoint, {
    headers: { cookie: client.cookie, 'if-none-match': etag }, signal: AbortSignal.timeout(4000),
  });
}

async function checkImageCache(client: Client, endpoint: string, response: Response) {
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  const cache = response.headers.get('cache-control') ?? '';
  assert.match(cache, /\bprivate\b/);
  assert.match(cache, /\bno-cache\b/);
  assert.doesNotMatch(cache, /\bno-store\b/);
  const etag = response.headers.get('etag');
  assert.ok(etag);
  const cached = await readWithTag(client, endpoint, etag);
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('etag'), etag);
  assert.equal((await cached.arrayBuffer()).byteLength, 0);
  return etag;
}

function expense(payerId: string, participantIds: string[], amount = 12000) {
  return { id: id(), day: 1, name: '午饭', category: '餐饮', currency: 'CNY', amount,
    rate: 1, payerId, split: { mode: 'equal', participantIds } };
}

async function createPair(t: TestContext) {
  const fixture = testData(t);
  const url = await startServer(fixture);
  const owner = new Client(url);
  const guest = new Client(url);
  const { account: a } = await owner.register('房主');
  const room = await owner.create('旅行本', 2);
  const { account: b } = await guest.register('同行人', 'room', await owner.invite(room.id));
  return { url, data: fixture.data, owner, guest, a, b, room };
}

async function events(client: Client, roomId: string) {
  const stop = new AbortController();
  const values: number[] = [];
  const response = await fetch(client.url + roomPath(roomId, '/events'), {
    headers: { cookie: client.cookie }, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(7000)]),
  });
  assert.equal(response.status, 200);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const task = (async () => {
    let buffer = '';
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      buffer += item.value;
      const frames = buffer.split('\n\n');
      buffer = frames.pop()!;
      for (const frame of frames) {
        if (frame.startsWith('data: ')) values.push(Number(frame.slice(6)));
      }
    }
  })().catch((err: unknown) => { if (!stop.signal.aborted) throw err; });
  return { values, close: async () => { stop.abort(); await task; } };
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return;
    await delay(20);
  }
  assert.fail('等待实时更新超时');
}

test('注册、并发入房、房间隔离、多人账本和归档恢复', { timeout: 30000 }, async (t) => {
  const fixture = testData(t);
  const url = await startServer(fixture);
  const owner = new Client(url);
  await owner.register('owner', 'beta', 'wrong', 403);
  const { account: a } = await owner.register('owner');
  assert.deepEqual(await owner.send('GET', '/api/me'), a);
  assert.deepEqual(await owner.send('GET', '/api/rooms'), []);

  const solo = await owner.create('单人', 1);
  const pair = await owner.create('双人', 2);
  const group = await owner.create('四人', 4);
  await owner.create('超额', 1, 409);
  assert.deepEqual([solo.memberCount, solo.capacity, solo.role], [1, 1, 'owner']);
  assert.equal((await owner.snapshot(solo.id)).trip.inviteCode, null);
  const singleExpense = expense(a.id, [a.id]);
  await owner.send('POST', roomPath(solo.id, '/expenses'), singleExpense);
  assert.equal((await owner.snapshot(solo.id)).ledger.balances[a.id], 0);

  const bClient = new Client(url);
  const pairCode = await owner.invite(pair.id);
  const { account: b, roomId } = await bClient.register('guest-b', 'room', pairCode);
  assert.equal(roomId, pair.id);
  assert.equal((await bClient.snapshot(pair.id)).trip.inviteCode, null);
  const plan = { id: id(), day: 1, title: '会合', time: '11:00' };
  await bClient.send('POST', roomPath(pair.id, '/plans'), plan);
  assert.equal((await owner.snapshot(pair.id)).plans[0].id, plan.id);
  assert.equal((await owner.snapshot(group.id)).plans.length, 0);
  const failed = new Client(url);
  await failed.register('later-owner', 'room', pairCode, 409);
  await failed.send('POST', '/api/login', { name: 'later-owner', pin }, 401);
  await failed.register('later-owner');
  assert.equal((await failed.create('三人', 3)).capacity, 3);
  await bClient.send('GET', roomPath(group.id, '/snapshot'), undefined, 404);

  const groupCode = await owner.invite(group.id);
  await bClient.send('POST', '/api/rooms/join', { code: groupCode });
  const earlyExpense = expense(a.id, [a.id, b.id]);
  await owner.send('POST', roomPath(group.id, '/expenses'), earlyExpense);
  const candidates = [new Client(url), new Client(url), new Client(url)];
  for (const [index, client] of candidates.entries()) await client.register('candidate-' + index);
  const results = await Promise.all(candidates.map((client) => fetch(url + '/api/rooms/join', {
    method: 'POST', headers: { cookie: client.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code: groupCode }),
  }).then((res) => res.status)));
  assert.deepEqual(results.sort(), [200, 200, 409]);
  let snap = await owner.snapshot(group.id);
  assert.equal(snap.members.length, 4);
  assert.equal(snap.trip.inviteCode, null);
  await bClient.send('POST', '/api/rooms/join', { code: groupCode });
  const nascent = snap.members.filter((member) => member.id !== a.id && member.id !== b.id);
  const [c, d] = nascent;
  await owner.send('PUT', roomPath(group.id, '/expenses/' + earlyExpense.id),
    { ...earlyExpense, name: '原来的午饭', baseVersion: snap.expenses[0].version });
  const newExpense = expense(a.id, [a.id, b.id, c.id], 10000);
  await owner.send('POST', roomPath(group.id, '/expenses'), newExpense);
  snap = await owner.snapshot(group.id);
  assert.deepEqual(snap.expenses.find((entry) => entry.id === earlyExpense.id)?.shares, { [a.id]: 6000, [b.id]: 6000 });
  assert.deepEqual(snap.expenses.find((entry) => entry.id === newExpense.id)?.shares, { [a.id]: 3334, [b.id]: 3333, [c.id]: 3333 });
  assert.equal(snap.ledger.balances[d.id], 0);
  assert.equal(snap.ledger.balances[a.id], 12666);
  await bClient.send('POST', roomPath(group.id, '/repayments'), { id: id(), fromId: b.id, toId: a.id, amountFen: 1000 });
  assert.equal((await owner.snapshot(group.id)).ledger.balances[a.id], 11666);

  const photo = id();
  const photoUrl = roomPath(pair.id, '/photos/' + photo);
  const first = await events(owner, pair.id);
  const second = await events(owner, group.id);
  try {
    await waitFor(() => first.values.length === 1 && second.values.length === 1);
    const upload = await fetch(url + photoUrl + '?w=1&h=1', { method: 'PUT', headers: { cookie: owner.cookie }, body: jpeg });
    assert.equal(upload.status, 200);
    await waitFor(() => first.values.length === 2);
    assert.equal(second.values.length, 1);
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
  const photoRead = await fetch(url + photoUrl, { headers: { cookie: bClient.cookie } });
  assert.deepEqual(Buffer.from(await photoRead.arrayBuffer()), jpeg);
  await bClient.send('POST', photoUrl + '/notes', { id: id(), text: '车站' });
  assert.equal((await owner.snapshot(pair.id)).notes[0].text, '车站');
  await failed.send('GET', photoUrl, undefined, 404);
  await bClient.send('GET', roomPath(group.id, '/photos/' + photo), undefined, 404);
  await bClient.send('POST', roomPath(group.id, '/archive'), { baseVersion: snap.version }, 403);
  await bClient.send('POST', roomPath(group.id, '/restore'), {}, 403);
  await bClient.send('PUT', roomPath(group.id), { name: '无权限改名' }, 403);
  await owner.send('PUT', roomPath(group.id), { capacity: 3 }, 400);

  snap = await owner.snapshot(group.id);
  const archive = roomPath(group.id, '/archive');
  await owner.send('POST', archive, { baseVersion: snap.version, ackUnsettled: false }, 409);
  await owner.send('POST', archive, { baseVersion: snap.version - 1, ackUnsettled: true }, 409);
  const latePhoto = id();
  const lateUpload = new Promise<number>((resolve, reject) => {
    const req = request(url + roomPath(group.id, '/photos/' + latePhoto) + '?w=1&h=1', {
      method: 'PUT', headers: { cookie: owner.cookie, 'content-length': jpeg.length },
    }, (res) => { res.resume(); resolve(res.statusCode!); });
    req.once('error', reject);
    req.write(jpeg.subarray(0, 4));
    void (async () => {
      await delay(30);
      try {
        await owner.send('POST', archive, { baseVersion: snap.version, ackUnsettled: true });
      } catch (error) {
        reject(error);
      } finally {
        req.end(jpeg.subarray(4));
      }
    })();
  });
  assert.equal(await lateUpload, 409);
  assert.ok(!readdirSync(path.join(fixture.data, 'photos')).some((file) => file.startsWith(latePhoto)));
  await failed.send('POST', '/api/rooms/join', { code: groupCode }, 409);
  await owner.send('POST', roomPath(group.id, '/plans'), { id: id(), day: 1, title: '禁止编辑' }, 409);
  assert.ok((await bClient.snapshot(group.id)).trip.archivedAt);
  assert.equal((await bClient.snapshot(group.id)).expenses.length, 2);

  const next = await owner.create('下一趟', 1);
  await owner.send('POST', roomPath(group.id, '/restore'), {}, 409);
  const nextSnap = await owner.snapshot(next.id);
  await owner.send('POST', roomPath(next.id, '/archive'), { baseVersion: nextSnap.version });
  await owner.send('POST', roomPath(group.id, '/restore'), {});
  const restored = await owner.snapshot(group.id);
  assert.equal(restored.trip.archivedAt, null);
  assert.equal(restored.members.length, 4);
  assert.equal(restored.trip.capacity, 4);
});

test('只有仍有空位且未归档的房主能看到邀请码，重复加入不占席位', async (t) => {
  const url = await startServer(testData(t));
  const owner = new Client(url), guest = new Client(url), last = new Client(url);
  await owner.register('房主');
  const room = await owner.create('三人同行', 3);
  const code = await owner.invite(room.id);
  await guest.register('同行人', 'room', code);
  const active = await owner.snapshot(room.id);
  assert.equal(active.trip.inviteCode, code);
  assert.equal((await guest.snapshot(room.id)).trip.inviteCode, null);
  await guest.send('POST', '/api/rooms/join', { code });
  assert.equal((await owner.snapshot(room.id)).members.length, 2);

  await owner.send('POST', roomPath(room.id, '/archive'), { baseVersion: active.version });
  for (const client of [owner, guest]) assert.equal((await client.snapshot(room.id)).trip.inviteCode, null);
  await last.register('最后一位', 'room', code, 409);
  await owner.send('POST', roomPath(room.id, '/restore'), {});
  assert.equal(await owner.invite(room.id), code);
  assert.equal((await guest.snapshot(room.id)).trip.inviteCode, null);
  await last.register('最后一位', 'room', code);
  for (const client of [owner, guest, last]) {
    const full = await client.snapshot(room.id);
    assert.equal(full.members.length, 3);
    assert.equal(full.trip.inviteCode, null);
  }
});

test('JPEG 的 8 种 EXIF 方向只应用一次，镜像、宽高和拍摄时间都正确', async () => {
  // 原图四角按左上、右上、左下、右下依次标记为 A、B、C、D。
  const expected = ['ABCD', 'BADC', 'DCBA', 'CDAB', 'ACBD', 'CADB', 'DBCA', 'BDAC'];
  const corners = [[0, 0], [80, 0], [0, 60], [80, 60]];
  for (let tag = 1; tag <= 8; tag++) {
    const bytes = await sharp({ create: { width: 80, height: 60, channels: 3, background: 'red' } })
      .withMetadata({ orientation: tag })
      .withExif({ IFD2: { DateTimeOriginal: '2026:12:02 13:14:15' } })
      .jpeg().toBuffer();
    const file = new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' });
    const { source, orientation } = await imageForDecode(file);
    assert.equal(orientation, tag);
    assert.equal((await sharp(Buffer.from(await source.arrayBuffer())).metadata()).orientation, 1);
    assert.equal(await readTakenAt(file), '2026-12-02T13:14:15');

    const { width, height, matrix: [a, b, c, d, e, f] } = orientationTransform(orientation, 80, 60);
    assert.deepEqual([width, height], tag >= 5 ? [60, 80] : [80, 60]);
    const result = new Map(corners.map(([x, y], i) =>
      [`${a * x + c * y + e},${b * x + d * y + f}`, 'ABCD'[i]]));
    const order = ['0,0', `${width},0`, `0,${height}`, `${width},${height}`].map(key => result.get(key)).join('');
    assert.equal(order, expected[tag - 1], `EXIF ${tag}`);
  }
});

test('识别大端 EXIF，方向无效、数据截断或没有 EXIF 时保留原文件', async () => {
  // 大端 TIFF 的 IFD0 仅含一个 SHORT 类型的方向标签。
  const header = 'ffd8ffe100224578696600004d4d002a0000000800010112000300000001';
  const photo = (hex: string) => new File([Buffer.from(hex, 'hex')], 'test.jpg', { type: 'image/jpeg' });
  const { orientation, source } = await imageForDecode(photo(header + '0006000000000000ffd9'));
  assert.equal(orientation, 6);
  assert.equal(new DataView(await source.arrayBuffer()).getUint16(header.length / 2), 1);
  for (const hex of [header + '0009000000000000ffd9', header + '00', 'ffd8ffd9']) {
    const file = photo(hex);
    const fallback = await imageForDecode(file);
    assert.equal(fallback.orientation, 1);
    assert.equal(fallback.source, file);
  }
});

test('相册缩略图按比例缩小，原图和缩略图分别缓存，归档和删除后仍校验权限', { timeout: 20000 }, async (t) => {
  const { url, owner, guest, room } = await createPair(t);
  const outsider = new Client(url);
  await outsider.register('其他旅行者');
  const otherRoom = await owner.create('另一趟旅行', 1);
  const photoId = id();
  const original = roomPath(room.id, '/photos/' + photoId);
  const thumb = original + '?size=thumb';
  const source = await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#658f97' } })
    .jpeg().toBuffer();
  const upload = await owner.request('PUT', original + '?w=900&h=1200', new Uint8Array(source), 'image/jpeg');
  assert.equal(upload.status, 200);

  // 归档后才首次打开相册，旧照片也必须能在只读房间内生成预览。
  const { version } = await owner.snapshot(room.id);
  await owner.send('POST', roomPath(room.id, '/archive'), { baseVersion: version });
  const archivedVersion = (await guest.snapshot(room.id)).version;
  const [preview, duplicate] = await Promise.all([guest.request('GET', thumb), owner.request('GET', thumb)]);
  assert.equal(preview.status, 200);
  assert.equal(duplicate.status, 200);
  const small = Buffer.from(await preview.arrayBuffer());
  assert.deepEqual(Buffer.from(await duplicate.arrayBuffer()), small);
  const { format, width, height } = await sharp(small).metadata();
  assert.deepEqual([format, width, height], ['jpeg', 300, 400]);
  assert.ok(small.length < source.length);
  assert.equal((await guest.snapshot(room.id)).version, archivedVersion);

  const previewTag = preview.headers.get('etag');
  assert.ok(previewTag);
  const full = await readWithTag(guest, original, previewTag);
  assert.equal(full.status, 200);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), source);
  assert.notEqual(full.headers.get('etag'), previewTag);
  for (const [endpoint, response] of [[original, full], [thumb, preview]] as const) {
    const etag = await checkImageCache(guest, endpoint, response);
    assert.equal((await readWithTag(new Client(url), endpoint, etag)).status, 401);
    assert.equal((await readWithTag(outsider, endpoint, etag)).status, 404);
    assert.equal((await readWithTag(owner, endpoint.replace(room.id, otherRoom.id), etag)).status, 404);
  }

  await owner.send('POST', roomPath(room.id, '/restore'), {});
  await owner.send('DELETE', original);
  assert.equal((await readWithTag(guest, thumb, previewTag)).status, 404);
  assert.equal((await readWithTag(guest, original, full.headers.get('etag')!)).status, 404);
});

test('仅上传者可顺时针纠正照片，原图和缩略图同步，转一圈恢复原文件', { timeout: 20000 }, async (t) => {
  const { owner, guest, room } = await createPair(t);
  const original = roomPath(room.id, '/photos/' + id());
  const thumb = original + '?size=thumb';
  const rotate = original + '/rotate';
  const source = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), { raw: { width: 2, height: 1, channels: 3 } })
    .resize(800, 600, { fit: 'fill', kernel: 'nearest' }).jpeg().toBuffer();
  assert.equal((await guest.request('PUT', original + '?w=800&h=600', new Uint8Array(source), 'image/jpeg')).status, 200);
  const before = await owner.snapshot(room.id);
  const tags = await Promise.all([original, thumb].map(async endpoint => {
    const res = await owner.request('GET', endpoint);
    await res.arrayBuffer();
    return checkImageCache(owner, endpoint, res);
  }));
  await owner.send('POST', rotate, { rotation: 0 }, 403);
  await guest.send('POST', rotate, { rotation: 45 }, 400);
  await guest.send('POST', rotate, { rotation: 0 });
  await guest.send('POST', rotate, { rotation: 0 }, 409);
  const after = await owner.snapshot(room.id);
  assert.equal(after.version, before.version + 1);
  const { rotation, width, height } = after.photos[0];
  assert.deepEqual([rotation, width, height], [90, 600, 800]);
  for (const [endpoint, tag, w, h] of [[original, tags[0], 600, 800], [thumb, tags[1], 300, 400]] as const) {
    const res = await readWithTag(owner, endpoint, tag);
    assert.equal(res.status, 200);
    const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [w, h]);
    assert.ok(data[0] > 220 && data[data.length - 1] > 220); // 左红右蓝变为上红下蓝
    await checkImageCache(owner, endpoint, res);
  }
  for (const rotation of [90, 180, 270]) await guest.send('POST', rotate, { rotation });
  assert.deepEqual(Buffer.from(await (await owner.request('GET', original)).arrayBuffer()), source);
  const snapshot = await owner.snapshot(room.id);
  assert.equal(snapshot.photos[0].rotation, 0);
  await owner.send('POST', roomPath(room.id, '/archive'), { baseVersion: snapshot.version });
  await guest.send('POST', rotate, { rotation: 0 }, 409);
});

test('旧 SQLite 的成员、会话、照片、行程和账目保留，旧空房可认领', { timeout: 20000 }, async (t) => {
  const fixture = testData(t);
  const { data } = fixture;
  const oldRoom = id();
  const emptyRoom = id();
  const oldOwner = id();
  const oldGuest = id();
  const oldPhoto = id();
  const oldSession = id();
  const oldExpense = id();
  const oldPlan = id();
  const db = new DatabaseSync(path.join(data, 'trip.db'));
  db.exec(MIGRATIONS[0] + MIGRATIONS[1] + 'PRAGMA user_version = 2;');
  const insertRoom = db.prepare('INSERT INTO rooms (id, name, invite_code, created_at) VALUES (?, ?, ?, ?)');
  const joinedAt = '2026-10-30T01:00:00.000Z';
  insertRoom.run(oldRoom, '原来的旅行本', '123456', joinedAt);
  insertRoom.run(emptyRoom, '原来的空房', '654321', joinedAt);
  const user = db.prepare('INSERT INTO users (id, name, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)');
  const membership = db.prepare('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)');
  for (const [userId, name, time] of [[oldGuest, '旧成员', '2026-11-01T01:00:00.000Z'], [oldOwner, '老房主', joinedAt]]) {
    user.run(userId, name, name, scryptSync(pin, name, 32).toString('hex'), time);
    membership.run(oldRoom, userId, time);
  }
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(oldSession, oldGuest, joinedAt);
  db.prepare('INSERT INTO photos (id, room_id, uploader_id, created_at, width, height) VALUES (?, ?, ?, ?, 1, 1)')
    .run(oldPhoto, oldRoom, oldOwner, joinedAt);
  db.prepare('INSERT INTO plan_items (id, room_id, day, title, created_by, updated_by, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?)')
    .run(oldPlan, oldRoom, '老行程', oldOwner, oldOwner, joinedAt, joinedAt);
  db.prepare(`INSERT INTO expenses (id, room_id, day, name, category, currency, amount, rate_micro, cny_fen,
    payer_id, split_mode, created_by, updated_by, created_at, updated_at) VALUES (?, ?, 1, '老账', '餐饮', 'CNY',
    2000, 1000000, 2000, ?, 'equal', ?, ?, ?, ?)`).run(oldExpense, oldRoom, oldOwner, oldOwner, oldOwner, joinedAt, joinedAt);
  const share = db.prepare('INSERT INTO expense_shares (expense_id, user_id, fen) VALUES (?, ?, 1000)');
  share.run(oldExpense, oldOwner);
  share.run(oldExpense, oldGuest);
  db.close();
  mkdirSync(path.join(data, 'photos'));
  writeFileSync(path.join(data, 'photos', oldPhoto + '.jpg'), jpeg);

  const url = await startServer(fixture);
  const owner = new Client(url);
  assert.equal((await owner.send<Account>('POST', '/api/login', { name: '老房主', pin })).id, oldOwner);
  const guest = new Client(url, 'sid=' + oldSession);
  assert.equal((await guest.send<Account>('GET', '/api/me')).id, oldGuest);
  const migrated = await guest.snapshot(oldRoom);
  assert.equal(migrated.photos[0].rotation, 0);
  assert.equal(migrated.trip.ownerId, oldOwner);
  assert.equal(migrated.trip.capacity, 2);
  assert.equal(migrated.plans[0].id, oldPlan);
  assert.equal(migrated.expenses[0].id, oldExpense);
  assert.equal(migrated.expenses[0].attachment, null);
  assert.equal(migrated.ledger.balances[oldGuest], -1000);
  const image = await fetch(url + roomPath(oldRoom, '/photos/' + oldPhoto), { headers: { cookie: guest.cookie } });
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), jpeg);
  const claimed = new Client(url);
  assert.equal((await claimed.register('新房主', 'room', '654321')).roomId, emptyRoom);
  assert.equal((await claimed.send<RoomSummary[]>('GET', '/api/rooms'))[0].role, 'owner');
});

test('旧日元账目升级后保留房间汇率、历史汇率、人民币分摊和图片附件', { timeout: 20000 }, async (t) => {
  const fixture = testData(t);
  const db = new DatabaseSync(path.join(fixture.data, 'trip.db'));
  const room = id(), user = id(), bill = id(), image = id(), file = id(), session = id();
  const stamp = new Date().toISOString();
  try {
    db.exec(MIGRATIONS.slice(0, 4).join('\n') + 'PRAGMA user_version = 4;');
    db.prepare('INSERT INTO users (id, name, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(user, '老房主', 'salt', 'hash', stamp);
    db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(session, user, stamp);
    db.prepare(`INSERT INTO rooms (id, name, invite_code, created_at, owner_id, jpy_rate_micro)
      VALUES (?, '旧旅行', '123456', ?, ?, 49000)`).run(room, stamp, user);
    db.prepare('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)').run(room, user, stamp);
    db.prepare(`INSERT INTO expenses (id, room_id, day, name, category, currency, amount, rate_micro, cny_fen,
      payer_id, split_mode, created_by, updated_by, created_at, updated_at) VALUES (?, ?, 1, '车票', '交通', 'JPY',
      10000, 47500, 47500, ?, 'custom', ?, ?, ?, ?)`).run(bill, room, user, user, user, stamp, stamp);
    db.prepare('INSERT INTO expense_shares (expense_id, user_id, fen) VALUES (?, ?, 47500)').run(bill, user);
    db.prepare('INSERT INTO ledger_attachments (id, expense_id, uploader_id, file_key) VALUES (?, ?, ?, ?)')
      .run(image, bill, user, file);
  } finally {
    db.close();
  }
  const folder = path.join(fixture.data, 'ledger-attachments');
  mkdirSync(folder);
  writeFileSync(path.join(folder, file + '.jpg'), jpeg);
  const owner = new Client(await startServer(fixture), 'sid=' + session);
  const { trip, expenses, ledger } = await owner.snapshot(room);
  assert.deepEqual([trip.defaultCurrency, trip.rates.JPY, trip.jpyRate], ['CNY', 0.049, 0.049]);
  const old = expenses[0];
  assert.equal(old.derivedTotal, false);
  assert.deepEqual([old.id, old.currency, old.amount, old.rate, old.rateSource], [bill, 'JPY', 10000, 0.0475, 'reference']);
  assert.deepEqual([old.splitCurrency, old.originalShares, old.shares], ['CNY', null, { [user]: 47500 }]);
  assert.equal(ledger.totalFen, 47500);
  assert.deepEqual(old.attachment, { id: image, uploaderId: user });
  assert.deepEqual(await owner.readAttachment(attachmentPath(room, 'expenses', bill) + '?v=' + image), jpeg);
});

test('第 5 版旅行本升级时统一默认人民币，保留固定汇率，重启后尊重房主的新选择', { timeout: 20000 }, async t => {
  const fixture = testData(t);
  const db = new DatabaseSync(path.join(fixture.data, 'trip.db'));
  const room = id(), user = id(), session = id(), stamp = new Date().toISOString();
  try {
    db.exec(MIGRATIONS.slice(0, 5).join('\n') + 'PRAGMA user_version = 5;');
    db.prepare('INSERT INTO users (id, name, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(user, '房主', 'salt', 'hash', stamp);
    db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(session, user, stamp);
    db.prepare(`INSERT INTO rooms (id, name, invite_code, created_at, owner_id, default_currency)
      VALUES (?, '泰国旅行', '123456', ?, ?, 'THB')`).run(room, stamp, user);
    db.prepare('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)').run(room, user, stamp);
    db.prepare("INSERT INTO room_rates (room_id, currency, rate_micro) VALUES (?, 'THB', 210000)").run(room);
  } finally {
    db.close();
  }
  const owner = new Client(await startServer(fixture), 'sid=' + session);
  const { trip } = await owner.snapshot(room);
  assert.equal(trip.defaultCurrency, 'CNY');
  assert.equal(trip.rates.THB, 0.21);
  assert.ok(trip.fixedCurrencies.includes('THB'));
  await owner.send('PUT', roomPath(room), {
    name: trip.name, destination: trip.destination, startDate: trip.startDate, dayCount: trip.dayCount,
    baseVersion: trip.settingsVersion, defaultCurrency: 'THB',
  });
  await fixture.stop!();
  const reopened = new Client(await startServer(fixture), 'sid=' + session);
  assert.equal((await reopened.snapshot(room)).trip.defaultCurrency, 'THB');
});

test('支出名称留空按类别命名，手填名称按原文保留', async t => {
  const { owner, guest, room, a, b } = await createPair(t);
  const endpoint = roomPath(room.id, '/expenses');
  const input = { ...expense(a.id, [a.id, b.id]), name: '  ', category: '交通' };
  const created = await owner.send<Expense>('POST', endpoint, input);
  assert.equal(created.name, '交通');
  await owner.send('PUT', endpoint + '/' + created.id, { ...input, baseVersion: created.version, name: '机场快线' });
  assert.equal((await guest.snapshot(room.id)).expenses[0].name, '机场快线');
});

test('支出和还款的图片备注遵守房间权限、单图替换与归档只读规则', { timeout: 20000 }, async (t) => {
  const { url, data, owner, guest, a, b, room } = await createPair(t);
  const outsider = new Client(url);
  await outsider.register('其他旅行的人');
  const otherRoom = await owner.create('其他旅行本', 1);
  const roomId = room.id;
  const bill = await owner.send<Expense>('POST', roomPath(roomId, '/expenses'), expense(a.id, [a.id, b.id]));
  const billImage = attachmentPath(roomId, 'expenses', bill.id);
  const firstImage = id();
  const secondImage = id();
  const savedImages = () => readdirSync(path.join(data, 'ledger-attachments'));
  const replacement = Buffer.from(jpeg);
  replacement[3] = 225;

  await guest.uploadAttachment(billImage, firstImage, '', 400, Buffer.from('bad jpeg'));
  let snap = await owner.snapshot(roomId);
  assert.equal(snap.expenses[0].id, bill.id);
  assert.equal(snap.expenses[0].attachment, null);
  const before = snap.ledger;

  const first = { id: firstImage, uploaderId: b.id };
  assert.deepEqual(await guest.uploadAttachment(billImage, firstImage), first);
  assert.deepEqual(await guest.uploadAttachment(billImage, firstImage), first);
  assert.equal(savedImages().length, 1);
  assert.deepEqual((await owner.snapshot(roomId)).expenses[0].attachment, first);
  assert.deepEqual(await owner.readAttachment(billImage + '?v=' + firstImage), jpeg);
  await outsider.send('GET', billImage, undefined, 404);
  await owner.send('GET', attachmentPath(otherRoom.id, 'expenses', bill.id), undefined, 404);
  await owner.uploadAttachment(billImage, id(), firstImage, 403);
  await owner.send('DELETE', billImage + '?id=' + firstImage, undefined, 403);
  await guest.uploadAttachment(billImage, secondImage, '', 409);
  assert.deepEqual(await guest.uploadAttachment(billImage, secondImage, firstImage, 200, replacement), {
    id: secondImage, uploaderId: b.id,
  });
  await guest.send('DELETE', billImage + '?id=' + firstImage, undefined, 409);
  await owner.send('GET', billImage + '?v=' + firstImage, undefined, 404);
  assert.deepEqual(await owner.readAttachment(billImage), replacement);
  assert.equal(savedImages().length, 1);

  snap = await owner.snapshot(roomId);
  assert.equal(snap.photos.length, 0);
  assert.deepEqual(snap.ledger, before);
  const repayment = await guest.send<Repayment>('POST', roomPath(roomId, '/repayments'),
    { id: id(), fromId: b.id, toId: a.id, amountFen: 2000 });
  const repaymentImage = attachmentPath(roomId, 'repayments', repayment.id);
  const transferImage = id();
  await guest.uploadAttachment(repaymentImage, transferImage);
  assert.equal(savedImages().length, 2);
  snap = await owner.snapshot(roomId);
  assert.deepEqual(snap.repayments[0].attachment, { id: transferImage, uploaderId: b.id });
  assert.equal(snap.ledger.balances[b.id], -4000);
  assert.equal(snap.ledger.totalFen, before.totalFen);
  assert.equal(snap.photos.length, 0);

  await owner.send('POST', roomPath(roomId, '/archive'), { baseVersion: snap.version, ackUnsettled: true });
  assert.deepEqual(await owner.readAttachment(billImage), replacement);
  assert.deepEqual(await owner.readAttachment(repaymentImage), jpeg);
  await guest.uploadAttachment(billImage, id(), secondImage, 409);
  await guest.send('DELETE', repaymentImage + '?id=' + transferImage, undefined, 409);
  await owner.send('POST', roomPath(roomId, '/restore'), {});
  await guest.send('DELETE', billImage + '?id=' + secondImage);
  await guest.send('DELETE', billImage + '?id=' + secondImage);
  assert.equal(savedImages().length, 1);
  await owner.send('GET', billImage, undefined, 404);
  await owner.send('DELETE', roomPath(roomId, '/repayments/' + repayment.id));
  await owner.send('GET', repaymentImage, undefined, 404);
  snap = await owner.snapshot(roomId);
  assert.equal(snap.expenses[0].attachment, null);
  assert.deepEqual(snap.ledger, before);
});

test('支出和还款缩略图按图片版本缓存，替换和移除后旧缓存失效', { timeout: 20000 }, async (t) => {
  const { url, owner, guest, room, a, b } = await createPair(t);
  const outsider = new Client(url);
  await outsider.register('其他旅行者');
  const otherRoom = await owner.create('另一趟旅行', 1);
  const bill = await owner.send<Expense>('POST', roomPath(room.id, '/expenses'), expense(a.id, [a.id, b.id]));
  const repayment = await owner.send<Repayment>('POST', roomPath(room.id, '/repayments'),
    { id: id(), fromId: b.id, toId: a.id, amountFen: 2000 });
  const landscape = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#68a788' } }).jpeg().toBuffer();
  const portrait = await sharp(landscape).rotate(90).jpeg().toBuffer();

  for (const [kind, entry] of [['expenses', bill], ['repayments', repayment]] as const) {
    const endpoint = attachmentPath(room.id, kind, entry.id);
    const first = id(), next = id();
    const oldThumb = endpoint + '?v=' + first + '&size=thumb';
    const newThumb = endpoint + '?v=' + next + '&size=thumb';
    await guest.uploadAttachment(endpoint, first, '', 200, Buffer.from(landscape));
    const preview = await owner.request('GET', oldThumb);
    assert.equal(preview.status, 200);
    const small = Buffer.from(await preview.arrayBuffer());
    const { format, width, height } = await sharp(small).metadata();
    assert.deepEqual([format, width, height], ['jpeg', 400, 200]);
    assert.ok(small.length < landscape.length);
    const oldTag = await checkImageCache(owner, oldThumb, preview);
    assert.equal((await readWithTag(new Client(url), oldThumb, oldTag)).status, 401);
    assert.equal((await readWithTag(outsider, oldThumb, oldTag)).status, 404);
    assert.equal((await readWithTag(owner, oldThumb.replace(room.id, otherRoom.id), oldTag)).status, 404);

    await guest.uploadAttachment(endpoint, next, first, 200, Buffer.from(portrait));
    assert.equal((await readWithTag(owner, oldThumb, oldTag)).status, 404);
    const { version } = await owner.snapshot(room.id);
    await owner.send('POST', roomPath(room.id, '/archive'), { baseVersion: version, ackUnsettled: true });
    const updated = await readWithTag(owner, newThumb, oldTag);
    assert.equal(updated.status, 200);
    const current = await sharp(Buffer.from(await updated.arrayBuffer())).metadata();
    assert.deepEqual([current.format, current.width, current.height], ['jpeg', 200, 400]);
    const newTag = await checkImageCache(owner, newThumb, updated);
    assert.notEqual(newTag, oldTag);
    assert.deepEqual(await owner.readAttachment(endpoint + '?v=' + next), portrait);
    await owner.send('POST', roomPath(room.id, '/restore'), {});
    await guest.send('DELETE', endpoint + '?id=' + next);
    assert.equal((await readWithTag(owner, newThumb, newTag)).status, 404);
  }
});

test('先按全房净额结算，仅双方能看还款、登记、撤销和读写凭证，房主也不能代办', { timeout: 20000 }, async t => {
  const url = await startServer(testData(t));
  const owner = new Client(url), payer = new Client(url), receiver = new Client(url), other = new Client(url);
  const { account: a } = await owner.register('房主');
  const room = await owner.create('四人旅行', 4);
  const code = await owner.invite(room.id);
  const { account: b } = await payer.register('付款人', 'room', code);
  const { account: c } = await receiver.register('收款人', 'room', code);
  const { account: d } = await other.register('其他成员', 'room', code);
  const bills = roomPath(room.id, '/expenses');
  const endpoint = roomPath(room.id, '/repayments');
  // 房主给第四人垫付 50 元，第三人给第二人垫付 100 元。按加入顺序轧差后第二人要付两笔。
  await owner.send('POST', bills, expense(a.id, [d.id], 5000));
  await receiver.send('POST', bills, expense(c.id, [b.id], 10000));
  const pay = { fromId: b.id, toId: c.id, amountFen: 5000 };
  const owed = { fromId: b.id, toId: a.id, amountFen: 5000 };
  const last = { fromId: d.id, toId: c.id, amountFen: 5000 };
  const snap = await payer.snapshot(room.id);
  assert.deepEqual(snap.suggestions, [owed, pay]);
  assert.deepEqual(snap.ledger.balances, { [b.id]: -10000 });
  assert.deepEqual((await owner.snapshot(room.id)).suggestions, [owed]);
  assert.deepEqual((await receiver.snapshot(room.id)).suggestions, [pay, last]);
  assert.deepEqual((await other.snapshot(room.id)).suggestions, [last]);
  const partial = { ...pay, amountFen: 1800, id: id(), suggestionVersion: snap.version };
  await owner.send('POST', endpoint, partial, 403);
  await other.send('POST', endpoint, partial, 403);
  await receiver.send('POST', endpoint, partial);
  const image = attachmentPath(room.id, 'repayments', partial.id);
  const imageId = id();
  const body = await sharp({ create: { width: 600, height: 480, channels: 3, background: '#345678' } }).jpeg().toBuffer();
  await receiver.uploadAttachment(image, imageId, '', 200, Buffer.from(body));
  const thumb = image + '?v=' + imageId + '&size=thumb';
  const response = await payer.request('GET', thumb);
  assert.equal(response.status, 200);
  const etag = response.headers.get('etag')!;
  await response.arrayBuffer();
  assert.deepEqual(await payer.readAttachment(image), body);
  for (const client of [owner, other]) {
    const view = await client.snapshot(room.id);
    assert.equal(view.expenses.length, 2);
    assert.deepEqual(view.repayments, []);
    assert.ok(!JSON.stringify(view).includes(imageId));
    await client.send('DELETE', endpoint + '/' + partial.id, undefined, 403);
    await client.send('GET', image, undefined, 404);
    assert.equal((await readWithTag(client, thumb, etag)).status, 404);
    await client.uploadAttachment(image, id(), imageId, 404);
    await client.send('DELETE', image + '?id=' + imageId, undefined, 404);
  }
  const after = await payer.snapshot(room.id);
  assert.equal(after.repayments[0].createdBy, c.id);
  assert.deepEqual(after.suggestions, [owed, { ...pay, amountFen: 3200 }]);
  assert.deepEqual((await other.snapshot(room.id)).suggestions, [last]);
  await payer.send('POST', endpoint, { ...pay, id: id(), amountFen: 3200, suggestionVersion: after.version });
  assert.deepEqual((await receiver.snapshot(room.id)).suggestions, [last]);
  await payer.send('DELETE', endpoint + '/' + partial.id);
  assert.deepEqual((await receiver.snapshot(room.id)).suggestions, [{ ...pay, amountFen: 1800 }, last]);
  const current = await owner.snapshot(room.id);
  await owner.send('POST', roomPath(room.id, '/archive'), { baseVersion: current.version, ackUnsettled: true });
  assert.equal((await owner.snapshot(room.id)).repayments.length, 0);
  const archived = await receiver.snapshot(room.id);
  assert.equal(archived.repayments.length, 1);
  await receiver.send('DELETE', endpoint + '/' + archived.repayments[0].id, undefined, 409);
});

test('过期账目编辑和同时登记同一条还款建议会冲突，原请求可重试', { timeout: 20000 }, async (t) => {
  const { owner, guest, a, b, room } = await createPair(t);
  const roomId = room.id;
  const expenses = roomPath(roomId, '/expenses');
  const repayments = roomPath(roomId, '/repayments');
  const input = expense(a.id, [a.id, b.id]);
  const oldBill = await owner.send<Expense>('POST', expenses, input);
  const edit = { ...input, baseVersion: oldBill.version };
  const latest = await guest.send<Expense>('PUT', expenses + '/' + oldBill.id, { ...edit, name: '新账目名称' });
  const stale = await owner.send<ApiError>('PUT', expenses + '/' + oldBill.id, { ...edit, name: '旧页面的修改' }, 409);
  assert.equal(stale.code, 'conflict');
  assert.deepEqual(stale.current, latest);

  const snapshot = await owner.snapshot(roomId);
  const inputA = { id: id(), fromId: b.id, toId: a.id, amountFen: 6000, suggestionVersion: snapshot.version };
  const inputB = { ...inputA, id: id() };
  const attempts = [
    { client: owner, input: inputA },
    { client: guest, input: inputB },
  ];
  const responses = await Promise.all(attempts.map(({ client, input }) =>
    client.request('POST', repayments, JSON.stringify(input), 'application/json')));
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  const replies = await Promise.all(responses.map((response) => response.json()));
  const won = responses.findIndex((response) => response.ok);
  const { client, input: accepted } = attempts[won];
  assert.equal(replies[1 - won].code, 'conflict');
  assert.deepEqual(await client.send<Repayment>('POST', repayments, accepted), replies[won]);
  assert.equal((await owner.snapshot(roomId)).repayments.length, 1);
  assert.equal((await owner.snapshot(roomId)).ledger.balances[b.id], 0);
  await guest.send('POST', repayments, { id: id(), fromId: b.id, toId: a.id, amountFen: 100 });
  assert.equal((await owner.snapshot(roomId)).repayments.length, 2);
});

test('人民币实付按日元明细分摊，重试、修改原币明细和后来入房都不改变旧账份额', { timeout: 20000 }, async (t) => {
  const url = await startServer(testData(t));
  const owner = new Client(url);
  const { account: a } = await owner.register('房主');
  const room = await owner.create('采购', 4);
  const code = await owner.invite(room.id);
  const guest = new Client(url);
  const { account: b } = await guest.register('小王', 'room', code);
  const { account: c } = await new Client(url).register('小李', 'room', code);
  const endpoint = roomPath(room.id, '/expenses');
  const originals = { [a.id]: 5000, [b.id]: 3000, [c.id]: 2000 };
  const input = { ...expense(a.id, [], 46238), split: { mode: 'custom', currency: 'JPY', shares: originals } };
  const bill = await owner.send<Expense>('POST', endpoint, input);
  assert.deepEqual([bill.cnyFen, bill.rateSource, bill.splitCurrency], [46238, 'actual', 'JPY']);
  assert.deepEqual(bill.originalShares, originals);
  assert.deepEqual(bill.shares, { [a.id]: 23119, [b.id]: 13871, [c.id]: 9248 });
  assert.deepEqual(await owner.send('POST', endpoint, input), bill);
  await guest.send('PUT', endpoint + '/' + bill.id, {
    ...input, baseVersion: bill.version, split: { mode: 'custom', shares: bill.shares },
  }, 409);

  const { account: d } = await new Client(url).register('后来加入', 'room', code);
  // 只改原币数值，人民币结果恰好相同，仍应保存新明细并递增版本。
  const doubled = { [a.id]: 10000, [b.id]: 6000, [c.id]: 4000 };
  const edit = { ...input, split: { ...input.split, shares: doubled }, baseVersion: bill.version };
  const edited = await guest.send<Expense>('PUT', endpoint + '/' + bill.id, edit);
  assert.equal(edited.version, bill.version + 1);
  assert.deepEqual(edited.originalShares, doubled);
  assert.deepEqual(edited.shares, bill.shares);
  assert.deepEqual(await guest.send('PUT', endpoint + '/' + bill.id, edit), edited);
  const snapshot = await owner.snapshot(room.id);
  assert.deepEqual(snapshot.expenses, [edited]);
  assert.deepEqual(snapshot.ledger, {
    totalFen: 46238, balances: { [a.id]: 23119, [b.id]: -13871, [c.id]: -9248, [d.id]: 0 },
  });
});

test('按欧元基准交叉换算，拒绝缺失币种、非法报价与无效日期', () => {
  const xml = `<Cube time="2025-01-02">
    <Cube currency='CNY' rate='7.2'/><Cube currency='JPY' rate='150'/>
    <Cube currency='KRW' rate='1440'/><Cube currency='THB' rate='36'/>
    <Cube currency='USD' rate='1.125'/><Cube currency='HKD' rate='8'/>
  </Cube>`;
  assert.deepEqual(parseReference(xml), {
    date: '2025-01-02', rates: { CNY: 1, JPY: 0.048, KRW: 0.005, THB: 0.2, USD: 6.4, EUR: 7.2, HKD: 0.9 },
  });
  assert.throws(() => parseReference(xml.replace('JPY', 'XXX')));
  assert.throws(() => parseReference(xml.replace('1440', '0')));
  assert.throws(() => parseReference(xml.replace('2025-01-02', '2025-02-30')));
});

test('外币明细可自动合计，手动汇率、实际扣款和房间参考汇率分别保存', { timeout: 20000 }, async (t) => {
  const { owner, guest, room, a, b } = await createPair(t);
  const endpoint = roomPath(room.id, '/expenses');
  const { trip } = await owner.snapshot(room.id);
  assert.equal(trip.defaultCurrency, 'CNY');
  assert.equal(trip.rates.JPY, trip.jpyRate);
  const settings = {
    name: trip.name, destination: trip.destination, startDate: trip.startDate, dayCount: trip.dayCount,
    baseVersion: trip.settingsVersion, defaultCurrency: 'THB', rates: { THB: 0.21 },
  };
  await guest.send('PUT', roomPath(room.id), settings, 403);
  await owner.send('PUT', roomPath(room.id), settings);
  const initial = (await guest.snapshot(room.id)).trip;
  assert.equal(initial.defaultCurrency, 'THB');
  assert.equal(initial.rates.THB, 0.21);
  assert.ok(initial.fixedCurrencies.includes('THB'));
  const split = { mode: 'custom', currency: 'THB', shares: { [a.id]: 12000, [b.id]: 14500 } };
  const input = { ...expense(a.id, [], 0), currency: 'THB', rate: 0.21, rateSource: 'reference', split };
  const estimated = await owner.send<Expense>('POST', endpoint, input);
  assert.equal(estimated.derivedTotal, true);
  assert.deepEqual([estimated.amount, estimated.cnyFen, estimated.rateSource], [26500, 5565, 'reference']);
  assert.deepEqual(estimated.originalShares, split.shares);
  assert.deepEqual(estimated.shares, { [a.id]: 2520, [b.id]: 3045 });
  await owner.send('PUT', roomPath(room.id), {
    ...settings, rates: { THB: null }, baseVersion: initial.settingsVersion,
  });
  const refreshed = await guest.snapshot(room.id);
  assert.equal(refreshed.trip.rates.THB, trip.rates.THB);
  assert.ok(!refreshed.trip.fixedCurrencies.includes('THB'));
  assert.deepEqual(refreshed.expenses[0], estimated);
  const path = endpoint + '/' + estimated.id;
  await guest.send('PUT', path, {
    ...input, rateSource: undefined, baseVersion: estimated.version, amount: estimated.amount,
  }, 409);
  // 明细合计没变，只切换为手填总额。编辑回填时必须能区分两种输入方式。
  const fixed = await guest.send<Expense>('PUT', path, {
    ...input, baseVersion: estimated.version, amount: estimated.amount,
  });
  assert.equal(fixed.derivedTotal, false);
  assert.equal(fixed.version, estimated.version + 1);
  const derived = await guest.send<Expense>('PUT', path, { ...input, baseVersion: fixed.version });
  assert.equal(derived.derivedTotal, true);
  assert.equal(derived.version, fixed.version + 1);

  const manual = { ...expense(a.id, [a.id, b.id], 10000), currency: 'JPY', rate: 0.0475, rateSource: 'manual' };
  const yen = await guest.send<Expense>('POST', endpoint, manual);
  assert.deepEqual([yen.rate, yen.rateSource, yen.cnyFen], [0.0475, 'manual', 47500]);
  const actual = await guest.send<Expense>('PUT', endpoint + '/' + yen.id, {
    ...manual, baseVersion: yen.version, rateSource: 'actual', paidFen: 47777,
  });
  assert.deepEqual([actual.cnyFen, actual.rateSource], [47777, 'actual']);
  assert.deepEqual(actual.shares, { [a.id]: 23889, [b.id]: 23888 });
  await guest.send('PUT', endpoint + '/' + yen.id, {
    ...manual, rateSource: undefined, baseVersion: actual.version,
  }, 409);
  assert.equal((await owner.snapshot(room.id)).ledger.totalFen, 5565 + 47777);
});

test('外币记账校验最小单位、币种、合计、成员和汇率，失败不留账', { timeout: 20000 }, async (t) => {
  const { owner, room, a, b } = await createPair(t);
  const endpoint = roomPath(room.id, '/expenses');
  const input = { ...expense(a.id, [a.id, b.id], 10000), currency: 'JPY', rate: 0.048, rateSource: 'manual' };
  const custom = { mode: 'custom', currency: 'JPY', shares: { [a.id]: 6000, [b.id]: 4000 } };
  for (const change of [
    { currency: 'ABC' }, { amount: 10000.5 }, { rate: 0 }, { amount: 0 },
    { rateSource: 'actual' }, { paidFen: -1 }, { paidFen: 1.2 }, { currency: 'CNY', paidFen: 100 },
    { split: { ...custom, currency: 'THB' } }, { split: { ...custom, shares: { [a.id]: 9999 } } },
    { split: { ...custom, shares: { [a.id]: 10001, [b.id]: -1 } } },
    { split: { ...custom, shares: { [a.id]: 5000.5, [b.id]: 4999.5 } } },
    { split: { ...custom, shares: { [a.id]: 5000, [id()]: 5000 } } },
    { split: { mode: 'custom', shares: { [a.id]: 47999 } } },
  ]) await owner.send('POST', endpoint, { ...input, ...change, id: id() }, 400);
  assert.deepEqual((await owner.snapshot(room.id)).expenses, []);
  // 老客户端没有传分摊币种时，金额仍是人民币分。
  const legacy = await owner.send<Expense>('POST', endpoint, {
    ...input, split: { mode: 'custom', shares: { [a.id]: 30000, [b.id]: 18000 } },
  });
  assert.equal(legacy.splitCurrency, 'CNY');
  assert.equal(legacy.originalShares, null);
  assert.deepEqual(legacy.shares, { [a.id]: 30000, [b.id]: 18000 });
  for (const [currency, amount, rate, fen] of [
    ['KRW', 10000, 0.0052, 5200], ['USD', 1234, 7.2, 8885], ['EUR', 321, 7.8, 2504], ['HKD', 1234, 0.92, 1135],
  ] as const) {
    const bill = await owner.send<Expense>('POST', endpoint, { ...input, id: id(), currency, amount, rate });
    assert.deepEqual([bill.currency, bill.amount, bill.cnyFen], [currency, amount, fen]);
  }
});

test('多人还款建议按应收与应付配对', () => {
  const suggested = suggestRepayments({ a: 700, b: 300, c: -800, d: -200 }, ['a', 'b', 'c', 'd']);
  assert.deepEqual(suggested, [
    { fromId: 'c', toId: 'a', amountFen: 700 },
    { fromId: 'c', toId: 'b', amountFen: 100 },
    { fromId: 'd', toId: 'b', amountFen: 200 },
  ]);
});
