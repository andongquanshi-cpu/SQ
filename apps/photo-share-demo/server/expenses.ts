// 账本：费用和还款。金额都是整数，人民币存分，日元存元。换算和分摊的规则在 shared/money.ts，前端用的是同一份。
// 修改费用时带上客户端看到的版本号：对方刚改过就拒绝，并把现在的内容返回给客户端，不会悄悄覆盖。
import { one, all, run, commit, now, room } from './store.ts';
import { HttpError } from './http.ts';
import { checkId, text, int, oneOf, obj } from './input.ts';
import { tripInfo, memberIds } from './room.ts';
import { LIMITS } from '../shared/limits.ts';
import type { CurrentUser } from './auth.ts';
import { CATEGORIES, MAX_AMOUNT, MIN_RATE_MICRO, MAX_RATE_MICRO, computeShares, rateToMicro, toCnyFen } from '../shared/money.ts';
import type { Currency, Expense, LedgerAttachment, Repayment, SplitInput, SplitMode } from '../shared/types.ts';

const ATTACHMENT_COLS = 'a.id AS attachmentId, a.uploader_id AS attachmentUploaderId';
interface AttachmentCols {
  attachmentId: string | null;
  attachmentUploaderId: string | null;
}

function toAttachment(id: string | null, uploaderId: string | null): LedgerAttachment | null {
  return id && uploaderId ? { id, uploaderId } : null;
}

const COLS = `e.id, e.day, e.name, e.category, e.currency, e.amount, e.rate_micro AS rateMicro, e.cny_fen AS cnyFen,
  e.payer_id AS payerId, e.split_mode AS splitMode, e.version, e.created_by AS createdBy, e.updated_by AS updatedBy,
  e.created_at AS createdAt, e.updated_at AS updatedAt, ${ATTACHMENT_COLS}`;
const EXPENSES_WITH_ATTACHMENT = 'expenses e LEFT JOIN ledger_attachments a ON a.expense_id = e.id';
type Row = Omit<Expense, 'rate' | 'shares' | 'attachment'> & AttachmentCols & { rateMicro: number };

function toExpense({ rateMicro, attachmentId, attachmentUploaderId, ...row }: Row, shares: Record<string, number>): Expense {
  return { ...row, rate: rateMicro / 1_000_000, shares, attachment: toAttachment(attachmentId, attachmentUploaderId) };
}

export function listExpenses(roomId: string): Expense[] {
  const shares = new Map<string, Record<string, number>>();
  for (const s of all<{ expenseId: string; userId: string; fen: number }>(`SELECT s.expense_id AS expenseId, s.user_id AS userId, s.fen
    FROM expense_shares s JOIN expenses e ON e.id = s.expense_id WHERE e.room_id = ? AND e.deleted = 0`, roomId)) {
    shares.set(s.expenseId, { ...shares.get(s.expenseId), [s.userId]: s.fen });
  }
  return all<Row>(`SELECT ${COLS} FROM ${EXPENSES_WITH_ATTACHMENT}
    WHERE e.room_id = ? AND e.deleted = 0 ORDER BY e.day, e.created_at`, roomId)
    .map((r) => toExpense(r, shares.get(r.id) ?? {}));
}

/** 本房间里的这笔费用，包括已作废的。 */
function find(roomId: string, id: string): { expense: Expense; deleted: boolean } | undefined {
  const row = one<Row & { deleted: number }>(`SELECT ${COLS}, e.deleted FROM ${EXPENSES_WITH_ATTACHMENT}
    WHERE e.id = ? AND e.room_id = ?`, id, roomId);
  if (!row) return undefined;
  const { deleted, ...rest } = row;
  const shares = Object.fromEntries(all<{ userId: string; fen: number }>(
    'SELECT user_id AS userId, fen FROM expense_shares WHERE expense_id = ?', id).map((s) => [s.userId, s.fen]));
  return { expense: toExpense(rest, shares), deleted: deleted === 1 };
}

function live(roomId: string, id: string): Expense {
  const found = find(roomId, id);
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
  if (mode === 'equal') {
    if (!Array.isArray(s.participantIds) || !s.participantIds.every((id) => typeof id === 'string')) {
      throw new HttpError(400, 'bad_request', '请选择平分成员');
    }
    return { mode, participantIds: s.participantIds };
  }
  if (mode === 'one') return { mode, userId: typeof s.userId === 'string' ? s.userId : '' };
  return { mode, shares: obj(s.shares, '分摊金额') as Record<string, number> };
}

function readInput(roomId: string, body: Record<string, unknown>, previous?: Expense): Parsed {
  const ids = memberIds(roomId);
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
  // 老版本的单人承担仍为其他成员写入零金额。沿用原承担人时保留这些历史行。
  const shares = split.mode === 'one' && previous?.splitMode === 'one' && previous.shares[split.userId] > 0
    ? { ...previous.shares, [split.userId]: cnyFen }
    : result.shares;
  return {
    day: int(body.day, 0, tripInfo(roomId).dayCount, '日期'),
    name: text(body.name, LIMITS.expenseName, '名称') || category,
    category, currency, amount, rateMicro, cnyFen, payerId, splitMode: split.mode, shares,
  };
}

function sameContent(p: Parsed, e: Expense): boolean {
  const ids = Object.keys(p.shares);
  return p.day === e.day && p.name === e.name && p.category === e.category && p.currency === e.currency
    && p.amount === e.amount && p.rateMicro / 1_000_000 === e.rate && p.payerId === e.payerId && p.splitMode === e.splitMode
    && ids.length === Object.keys(e.shares).length && ids.every((id) => p.shares[id] === e.shares[id]);
}

function writeShares(id: string, shares: Record<string, number>): void {
  run('DELETE FROM expense_shares WHERE expense_id = ?', id);
  for (const [userId, fen] of Object.entries(shares)) {
    run('INSERT INTO expense_shares (expense_id, user_id, fen) VALUES (?, ?, ?)', id, userId, fen);
  }
}

export function createExpense(roomId: string, me: CurrentUser, raw: unknown): Expense {
  const body = obj(raw);
  const id = checkId(body.id);
  const existing = find(roomId, id);
  if (existing) {
    // 同一次新建的重试：直接返回已经存好的那笔。
    if (existing.expense.createdBy !== me.id) throw new HttpError(409, 'conflict', 'ID 冲突');
    if (existing.deleted) throw new HttpError(404, 'not_found', '这笔账已经作废了');
    return existing.expense;
  }
  const p = readInput(roomId, body);
  const t = now();
  commit(roomId, () => {
    const inserted = run(`INSERT INTO expenses (id, room_id, day, name, category, currency, amount, rate_micro, cny_fen, payer_id, split_mode,
      created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      id, roomId, p.day, p.name, p.category, p.currency, p.amount, p.rateMicro, p.cnyFen, p.payerId, p.splitMode, me.id, me.id, t, t);
    if (!inserted) throw new HttpError(409, 'conflict', 'ID 冲突');
    writeShares(id, p.shares);
  });
  return live(roomId, id);
}

export function updateExpense(roomId: string, me: CurrentUser, id: string, raw: unknown): Expense {
  const body = obj(raw);
  const cur = live(roomId, checkId(id));
  const p = readInput(roomId, body, cur);
  if (sameContent(p, cur)) return cur; // 重复提交，或者什么都没改
  const base = typeof body.baseVersion === 'number' ? body.baseVersion : -1;
  commit(roomId, () => {
    const changed = run(`UPDATE expenses SET day = ?, name = ?, category = ?, currency = ?, amount = ?, rate_micro = ?, cny_fen = ?,
      payer_id = ?, split_mode = ?, version = version + 1, updated_by = ?, updated_at = ?
      WHERE id = ? AND room_id = ? AND deleted = 0 AND version = ?`,
      p.day, p.name, p.category, p.currency, p.amount, p.rateMicro, p.cnyFen, p.payerId, p.splitMode, me.id, now(), id, roomId, base);
    if (changed === 0) throw new HttpError(409, 'conflict', '对方刚改过这笔账', live(roomId, id));
    writeShares(id, p.shares);
  });
  return live(roomId, id);
}

/** 作废：账目保留在数据库里，只是不再算进账本。重复作废也算成功。 */
export function voidExpense(roomId: string, me: CurrentUser, id: string): void {
  const found = find(roomId, checkId(id));
  if (!found || found.deleted) return;
  commit(roomId, () => run('UPDATE expenses SET deleted = 1, updated_by = ?, updated_at = ? WHERE id = ? AND room_id = ?', me.id, now(), id, roomId));
}

// ---- 还款：记了就算，不需要对方确认。记错了可以撤销。----
const REPAY_COLS = `r.id, r.from_id AS fromId, r.to_id AS toId, r.amount_fen AS amountFen, r.created_by AS createdBy,
  r.created_at AS createdAt, ${ATTACHMENT_COLS}`;
const REPAYMENTS_WITH_ATTACHMENT = 'repayments r LEFT JOIN ledger_attachments a ON a.repayment_id = r.id';
type RepaymentRow = Omit<Repayment, 'attachment'> & AttachmentCols;

function toRepayment({ attachmentId, attachmentUploaderId, ...row }: RepaymentRow): Repayment {
  return { ...row, attachment: toAttachment(attachmentId, attachmentUploaderId) };
}

export function listRepayments(roomId: string): Repayment[] {
  return all<RepaymentRow>(`SELECT ${REPAY_COLS} FROM ${REPAYMENTS_WITH_ATTACHMENT}
    WHERE r.room_id = ? AND r.deleted = 0 ORDER BY r.created_at`, roomId).map(toRepayment);
}

function repeatedRepayment(roomId: string, id: string, userId: string): Repayment | undefined {
  const existing = one<RepaymentRow & { deleted: number }>(`SELECT ${REPAY_COLS}, r.deleted
    FROM ${REPAYMENTS_WITH_ATTACHMENT} WHERE r.id = ? AND r.room_id = ?`, id, roomId);
  if (!existing) return;
  if (existing.createdBy !== userId) throw new HttpError(409, 'conflict', 'ID 冲突');
  const { deleted, ...repayment } = existing;
  if (deleted) throw new HttpError(404, 'not_found', '这笔还款已经撤销了');
  return toRepayment(repayment);
}

export function createRepayment(roomId: string, me: CurrentUser, raw: unknown): Repayment {
  const body = obj(raw);
  const id = checkId(body.id);
  const existing = repeatedRepayment(roomId, id, me.id);
  if (existing) return existing;
  const ids = memberIds(roomId);
  const fromId = typeof body.fromId === 'string' ? body.fromId : '';
  const toId = typeof body.toId === 'string' ? body.toId : '';
  if (!ids.includes(fromId) || !ids.includes(toId) || fromId === toId) throw new HttpError(400, 'bad_request', '还款的两个人要是房间里的两位成员');
  const amountFen = int(body.amountFen, 1, MAX_AMOUNT.CNY, '还款金额');
  const suggestionVersion = body.suggestionVersion === undefined
    ? undefined
    : int(body.suggestionVersion, 1, Number.MAX_SAFE_INTEGER, '结算版本');
  const createdAt = now();
  return commit(roomId, () => {
    const concurrent = repeatedRepayment(roomId, id, me.id);
    if (concurrent) return concurrent;
    if (suggestionVersion !== undefined && suggestionVersion !== room(roomId).version) {
      throw new HttpError(409, 'conflict', '账本已更新，请刷新后重新选择还款建议');
    }
    const inserted = run(`INSERT INTO repayments (id, room_id, from_id, to_id, amount_fen, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`, id, roomId, fromId, toId, amountFen, me.id, createdAt);
    if (!inserted) throw new HttpError(409, 'conflict', 'ID 冲突');
    return { id, fromId, toId, amountFen, createdBy: me.id, createdAt, attachment: null };
  });
}

export function undoRepayment(roomId: string, id: string): void {
  const found = one<{ deleted: number }>('SELECT deleted FROM repayments WHERE id = ? AND room_id = ?', checkId(id), roomId);
  if (!found || found.deleted === 1) return;
  commit(roomId, () => run('UPDATE repayments SET deleted = 1 WHERE id = ? AND room_id = ?', id, roomId));
}
