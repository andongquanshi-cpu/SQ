// 账本：费用和还款。金额都是整数，人民币存分，日元存元。换算和分摊的规则在 shared/money.ts，前端用的是同一份。
// 修改费用时带上客户端看到的版本号：对方刚改过就拒绝，并把现在的内容返回给客户端，不会悄悄覆盖。
import { one, all, run, commit, now, ROOM_ID } from './store.ts';
import { HttpError } from './http.ts';
import { checkId, text, int, oneOf, obj } from './input.ts';
import { tripInfo, memberIds } from './room.ts';
import type { CurrentUser } from './auth.ts';
import { CATEGORIES, MAX_AMOUNT, MIN_RATE_MICRO, MAX_RATE_MICRO, computeShares, rateToMicro, toCnyFen } from '../shared/money.ts';
import type { Currency, Expense, Repayment, SplitInput, SplitMode } from '../shared/types.ts';

const COLS = `id, day, name, category, currency, amount, rate_micro AS rateMicro, cny_fen AS cnyFen, payer_id AS payerId,
  split_mode AS splitMode, version, created_by AS createdBy, updated_by AS updatedBy, created_at AS createdAt, updated_at AS updatedAt`;
type Row = Omit<Expense, 'rate' | 'shares'> & { rateMicro: number };

function toExpense({ rateMicro, ...row }: Row, shares: Record<string, number>): Expense {
  return { ...row, rate: rateMicro / 1_000_000, shares };
}

export function listExpenses(): Expense[] {
  const shares = new Map<string, Record<string, number>>();
  for (const s of all<{ expenseId: string; userId: string; fen: number }>(`SELECT s.expense_id AS expenseId, s.user_id AS userId, s.fen
    FROM expense_shares s JOIN expenses e ON e.id = s.expense_id WHERE e.room_id = ? AND e.deleted = 0`, ROOM_ID)) {
    shares.set(s.expenseId, { ...shares.get(s.expenseId), [s.userId]: s.fen });
  }
  return all<Row>(`SELECT ${COLS} FROM expenses WHERE room_id = ? AND deleted = 0 ORDER BY day, created_at`, ROOM_ID)
    .map((r) => toExpense(r, shares.get(r.id) ?? {}));
}

/** 本房间里的这笔费用，包括已作废的。 */
function find(id: string): { expense: Expense; deleted: boolean } | undefined {
  const row = one<Row & { deleted: number }>(`SELECT ${COLS}, deleted FROM expenses WHERE id = ? AND room_id = ?`, id, ROOM_ID);
  if (!row) return undefined;
  const { deleted, ...rest } = row;
  const shares = Object.fromEntries(all<{ userId: string; fen: number }>(
    'SELECT user_id AS userId, fen FROM expense_shares WHERE expense_id = ?', id).map((s) => [s.userId, s.fen]));
  return { expense: toExpense(rest, shares), deleted: deleted === 1 };
}

function live(id: string): Expense {
  const found = find(id);
  if (!found || found.deleted) throw new HttpError(404, 'not_found', '这笔账不存在，可能已经作废了');
  return found.expense;
}

interface Parsed {
  day: number; name: string; category: string; currency: Currency; amount: number; rateMicro: number;
  cnyFen: number; payerId: string; splitMode: SplitMode; shares: Record<string, number>;
}

function readSplit(v: unknown): SplitInput {
  const s = obj(v, '分摊方式');
  const mode = oneOf(s.mode, ['equal', 'one', 'custom'] as const, '分摊方式');
  if (mode === 'equal') return { mode };
  if (mode === 'one') return { mode, userId: typeof s.userId === 'string' ? s.userId : '' };
  return { mode, shares: obj(s.shares, '分摊金额') as Record<string, number> };
}

function readInput(body: Record<string, unknown>): Parsed {
  const ids = memberIds();
  if (ids.length < 2) throw new HttpError(400, 'bad_request', '等对方加入房间后再记账');
  const currency = oneOf(body.currency, ['CNY', 'JPY'] as const, '币种');
  const amount = int(body.amount, 1, MAX_AMOUNT[currency], '金额');
  let rateMicro = 1_000_000;
  if (currency === 'JPY') {
    rateMicro = typeof body.rate === 'number' && Number.isFinite(body.rate) ? rateToMicro(body.rate) : NaN;
    if (!(rateMicro >= MIN_RATE_MICRO && rateMicro <= MAX_RATE_MICRO)) {
      throw new HttpError(400, 'bad_request', '汇率要在 0.001 到 1 之间（1 日元换多少元）');
    }
  }
  const cnyFen = toCnyFen(currency, amount, rateMicro);
  if (cnyFen < 1) throw new HttpError(400, 'bad_request', '金额太小，换算成人民币不到 1 分');
  const category = oneOf(body.category, CATEGORIES, '类别');
  const payerId = typeof body.payerId === 'string' && ids.includes(body.payerId) ? body.payerId : '';
  if (!payerId) throw new HttpError(400, 'bad_request', '付款人不在这个房间');
  const split = readSplit(body.split);
  const result = computeShares(split, cnyFen, payerId, ids);
  if (!result.ok) throw new HttpError(400, 'bad_request', result.error);
  return {
    day: int(body.day, 0, tripInfo().dayCount, '日期'),
    name: text(body.name, 30, '名称') || category,
    category, currency, amount, rateMicro, cnyFen, payerId, splitMode: split.mode, shares: result.shares,
  };
}

function sameContent(p: Parsed, e: Expense): boolean {
  const ids = new Set([...Object.keys(p.shares), ...Object.keys(e.shares)]);
  return p.day === e.day && p.name === e.name && p.category === e.category && p.currency === e.currency
    && p.amount === e.amount && p.rateMicro / 1_000_000 === e.rate && p.payerId === e.payerId && p.splitMode === e.splitMode
    && [...ids].every((id) => (p.shares[id] ?? 0) === (e.shares[id] ?? 0));
}

function writeShares(id: string, shares: Record<string, number>): void {
  run('DELETE FROM expense_shares WHERE expense_id = ?', id);
  for (const [userId, fen] of Object.entries(shares)) {
    run('INSERT INTO expense_shares (expense_id, user_id, fen) VALUES (?, ?, ?)', id, userId, fen);
  }
}

export function createExpense(me: CurrentUser, raw: unknown): Expense {
  const body = obj(raw);
  const id = checkId(body.id);
  const existing = find(id);
  if (existing) {
    // 同一次新建的重试：直接返回已经存好的那笔。
    if (existing.expense.createdBy !== me.id) throw new HttpError(409, 'conflict', 'ID 冲突');
    if (existing.deleted) throw new HttpError(404, 'not_found', '这笔账已经作废了');
    return existing.expense;
  }
  const p = readInput(body);
  const t = now();
  commit(() => {
    run(`INSERT INTO expenses (id, room_id, day, name, category, currency, amount, rate_micro, cny_fen, payer_id, split_mode,
      created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ROOM_ID, p.day, p.name, p.category, p.currency, p.amount, p.rateMicro, p.cnyFen, p.payerId, p.splitMode, me.id, me.id, t, t);
    writeShares(id, p.shares);
  });
  return live(id);
}

export function updateExpense(me: CurrentUser, id: string, raw: unknown): Expense {
  const body = obj(raw);
  const cur = live(checkId(id));
  const p = readInput(body);
  if (sameContent(p, cur)) return cur; // 重复提交，或者什么都没改
  const base = typeof body.baseVersion === 'number' ? body.baseVersion : -1;
  commit(() => {
    const changed = run(`UPDATE expenses SET day = ?, name = ?, category = ?, currency = ?, amount = ?, rate_micro = ?, cny_fen = ?,
      payer_id = ?, split_mode = ?, version = version + 1, updated_by = ?, updated_at = ?
      WHERE id = ? AND room_id = ? AND deleted = 0 AND version = ?`,
      p.day, p.name, p.category, p.currency, p.amount, p.rateMicro, p.cnyFen, p.payerId, p.splitMode, me.id, now(), id, ROOM_ID, base);
    if (changed === 0) throw new HttpError(409, 'conflict', '对方刚改过这笔账', live(id));
    writeShares(id, p.shares);
  });
  return live(id);
}

/** 作废：账目保留在数据库里，只是不再算进账本。重复作废也算成功。 */
export function voidExpense(me: CurrentUser, id: string): void {
  const found = find(checkId(id));
  if (!found || found.deleted) return;
  commit(() => run('UPDATE expenses SET deleted = 1, updated_by = ?, updated_at = ? WHERE id = ?', me.id, now(), id));
}

// ---- 还款：记了就算，不需要对方确认。记错了可以撤销。----
const REPAY_COLS = 'id, from_id AS fromId, to_id AS toId, amount_fen AS amountFen, created_by AS createdBy, created_at AS createdAt';

export function listRepayments(): Repayment[] {
  return all<Repayment>(`SELECT ${REPAY_COLS} FROM repayments WHERE room_id = ? AND deleted = 0 ORDER BY created_at`, ROOM_ID);
}

export function createRepayment(me: CurrentUser, raw: unknown): Repayment {
  const body = obj(raw);
  const id = checkId(body.id);
  const existing = one<Repayment & { deleted: number }>(`SELECT ${REPAY_COLS}, deleted FROM repayments WHERE id = ? AND room_id = ?`, id, ROOM_ID);
  if (existing) {
    if (existing.createdBy !== me.id) throw new HttpError(409, 'conflict', 'ID 冲突');
    const { deleted: _, ...repayment } = existing;
    return repayment;
  }
  const ids = memberIds();
  const fromId = typeof body.fromId === 'string' ? body.fromId : '';
  const toId = typeof body.toId === 'string' ? body.toId : '';
  if (!ids.includes(fromId) || !ids.includes(toId) || fromId === toId) throw new HttpError(400, 'bad_request', '还款的两个人要是房间里的两位成员');
  const amountFen = int(body.amountFen, 1, MAX_AMOUNT.CNY, '还款金额');
  commit(() => run(`INSERT INTO repayments (id, room_id, from_id, to_id, amount_fen, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, id, ROOM_ID, fromId, toId, amountFen, me.id, now()));
  return one<Repayment>(`SELECT ${REPAY_COLS} FROM repayments WHERE id = ?`, id)!;
}

export function undoRepayment(id: string): void {
  const found = one<{ deleted: number }>('SELECT deleted FROM repayments WHERE id = ? AND room_id = ?', checkId(id), ROOM_ID);
  if (!found || found.deleted === 1) return;
  commit(() => run('UPDATE repayments SET deleted = 1 WHERE id = ?', id));
}
