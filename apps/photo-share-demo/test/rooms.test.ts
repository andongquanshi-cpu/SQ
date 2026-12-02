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
import { MIGRATIONS } from '../server/schema.ts';
import type { Account, ApiError, Expense, LedgerAttachment, LedgerEntryKind, Repayment, RoomSummary, TripSnapshot } from '../shared/types.ts';
import { suggestRepayments } from '../shared/money.ts';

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
    env: { ...process.env, DATA_DIR: fixture.data, HOST: '127.0.0.1', PORT: '0', BETA_ACCESS_CODE: beta },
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

test('多人还款建议按应收与应付配对', () => {
  const suggested = suggestRepayments({ a: 700, b: 300, c: -800, d: -200 }, ['a', 'b', 'c', 'd']);
  assert.deepEqual(suggested, [
    { fromId: 'c', toId: 'a', amountFen: 700 },
    { fromId: 'c', toId: 'b', amountFen: 100 },
    { fromId: 'd', toId: 'b', amountFen: 200 },
  ]);
});
