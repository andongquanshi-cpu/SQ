// 费用保存原币最小单位、当时的汇率与人民币分摊结果，房间参考汇率变动不影响历史账目。
// 修改费用时带上客户端看到的版本号：对方刚改过就拒绝，并把现在的内容返回给客户端，不会悄悄覆盖。
import { one, all, run, commit, now, room } from './store.ts';
import { HttpError } from './http.ts';
import { checkId, text, int, oneOf, obj } from './input.ts';
import { tripInfo, memberIds } from './room.ts';
import { LIMITS } from '../shared/limits.ts';
import type { CurrentUser } from './auth.ts';
import { CATEGORIES, CURRENCIES, MAX_AMOUNT, computeExpense } from '../shared/money.ts';
import type { Expense, LedgerAttachment, Repayment, SplitInput } from '../shared/types.ts';

const ATTACHMENT_COLS = 'a.id AS attachmentId, a.uploader_id AS attachmentUploaderId';
interface AttachmentCols {
  attachmentId: string | null;
  attachmentUploaderId: string | null;
}

function toAttachment(id: string | null, uploaderId: string | null): LedgerAttachment | null {
  return id && uploaderId ? { id, uploaderId } : null;
}

const COLS = `e.id, e.day, e.name, e.category, e.currency, e.amount, e.rate_micro AS rateMicro, e.cny_fen AS cnyFen,
  e.rate_source AS rateSource, e.split_currency AS splitCurrency, e.derived_total AS derivedTotal,
  e.payer_id AS payerId, e.split_mode AS splitMode, e.version, e.created_by AS createdBy, e.updated_by AS updatedBy,
  e.created_at AS createdAt, e.updated_at AS updatedAt, ${ATTACHMENT_COLS}`;
const EXPENSES_WITH_ATTACHMENT = 'expenses e LEFT JOIN ledger_attachments a ON a.expense_id = e.id';
type Row = Omit<Expense, 'rate' | 'derivedTotal' | 'shares' | 'originalShares' | 'attachment'> &
  AttachmentCols & { rateMicro: number; derivedTotal: number };
type ShareRow = { userId: string; fen: number; originalAmount: number | null };

function toExpense({ rateMicro, derivedTotal, attachmentId, attachmentUploaderId, ...row }: Row, rows: ShareRow[]): Expense {
  const shares: Record<string, number> = {};
  let originalShares: Expense['originalShares'] = null;
  for (const { userId, fen, originalAmount } of rows) {
    shares[userId] = fen;
    if (originalAmount !== null) (originalShares ??= {})[userId] = originalAmount;
  }
  return { ...row, rate: rateMicro / 1_000_000, derivedTotal: derivedTotal === 1,
    shares, originalShares, attachment: toAttachment(attachmentId, attachmentUploaderId) };
}

export function listExpenses(roomId: string): Expense[] {
  const shares = new Map<string, ShareRow[]>();
  for (const s of all<ShareRow & { expenseId: string }>(`SELECT s.expense_id AS expenseId, s.user_id AS userId, s.fen, s.original_amount AS originalAmount
    FROM expense_shares s JOIN expenses e ON e.id = s.expense_id WHERE e.room_id = ? AND e.deleted = 0`, roomId)) {
    const rows = shares.get(s.expenseId) ?? [];
    rows.push(s);
    shares.set(s.expenseId, rows);
  }
  return all<Row>(`SELECT ${COLS} FROM ${EXPENSES_WITH_ATTACHMENT}
    WHERE e.room_id = ? AND e.deleted = 0 ORDER BY e.day, e.created_at`, roomId)
    .map((r) => toExpense(r, shares.get(r.id) ?? []));
}

/** 本房间里的这笔费用，包括已作废的。 */
function find(roomId: string, id: string): { expense: Expense; deleted: boolean } | undefined {
  const row = one<Row & { deleted: number }>(`SELECT ${COLS}, e.deleted FROM ${EXPENSES_WITH_ATTACHMENT}
    WHERE e.id = ? AND e.room_id = ?`, id, roomId);
  if (!row) return undefined;
  const { deleted, ...rest } = row;
  const shares = all<ShareRow>(
    'SELECT user_id AS userId, fen, original_amount AS originalAmount FROM expense_shares WHERE expense_id = ?', id);
  return { expense: toExpense(rest, shares), deleted: deleted === 1 };
}

function live(roomId: string, id: string): Expense {
  const found = find(roomId, id);
  if (!found || found.deleted) throw new HttpError(404, 'not_found', '这笔账不存在，可能已经作废了');
  return found.expense;
}

type Parsed = Pick<Expense, 'day' | 'name' | 'category' | 'currency' | 'amount' | 'derivedTotal' | 'rateSource' | 'cnyFen'
  | 'payerId' | 'splitMode' | 'splitCurrency' | 'shares' | 'originalShares'> & { rateMicro: number };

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
  const currency = s.currency === undefined ? 'CNY' : oneOf(s.currency, CURRENCIES, '分摊币种');
  const shares = Object.fromEntries(Object.entries(obj(s.shares, '分摊金额')).map(([id, value]) =>
    [id, int(value, 0, Number.MAX_SAFE_INTEGER, '分摊金额')]));
  return { mode, currency, shares };
}

function readInput(roomId: string, body: Record<string, unknown>, previous?: Expense): Parsed {
  const ids = memberIds(roomId);
  const trip = tripInfo(roomId);
  const currency = oneOf(body.currency, CURRENCIES, '币种');
  const amount = int(body.amount, 0, MAX_AMOUNT[currency], '金额');
  const paidFen = body.paidFen === undefined ? undefined : int(body.paidFen, 1, Number.MAX_SAFE_INTEGER, '实付人民币');
  const rateSource = body.rateSource === undefined ? undefined
    : oneOf(body.rateSource, ['actual', 'manual', 'reference'] as const, '汇率来源');
  const fallback = previous?.currency === currency && previous.rateSource === 'reference' ? previous.rate : trip.rates[currency];
  const rate = body.rate === undefined && rateSource !== 'manual' ? fallback : typeof body.rate === 'number' ? body.rate : NaN;
  const category = oneOf(body.category, CATEGORIES, '类别');
  const payerId = typeof body.payerId === 'string' && ids.includes(body.payerId) ? body.payerId : '';
  if (!payerId) throw new HttpError(400, 'bad_request', '付款人不在这个房间');
  const split = readSplit(body.split);
  // 旧表单只会回传人民币分摊金额，无法表达实付、外币明细或自动合计。
  if (previous && rateSource === undefined && (
    (previous.originalShares && (split.mode !== 'custom' || split.currency === 'CNY')) ||
    (previous.currency !== 'CNY' && previous.rateSource === 'actual' && paidFen === undefined) ||
    (previous.derivedTotal && amount !== 0)
  )) {
    throw new HttpError(409, 'conflict', '请刷新页面后再编辑，以保留这笔账的原币明细和实付信息', previous);
  }
  const result = computeExpense({ currency, amount, paidFen, rateSource, rate, payerId, split }, ids);
  if (!result.ok) throw new HttpError(400, 'bad_request', result.error);
  // 老版本的单人承担仍为其他成员写入零金额。沿用原承担人时保留这些历史行。
  const shares = split.mode === 'one' && previous?.splitMode === 'one' && previous.shares[split.userId] > 0
    ? { ...previous.shares, [split.userId]: result.cnyFen }
    : result.shares;
  return {
    day: int(body.day, 0, trip.dayCount, '日期'),
    name: text(body.name, LIMITS.expenseName, '名称') || category,
    category, currency, amount: result.amount, derivedTotal: amount === 0, rateMicro: result.rateMicro, rateSource: result.rateSource,
    cnyFen: result.cnyFen, payerId, splitMode: split.mode, splitCurrency: result.splitCurrency,
    shares, originalShares: result.originalShares,
  };
}

function sameContent(p: Parsed, e: Expense): boolean {
  const ids = Object.keys(p.shares);
  return p.day === e.day && p.name === e.name && p.category === e.category && p.currency === e.currency
    && p.amount === e.amount && p.rateMicro / 1_000_000 === e.rate && p.payerId === e.payerId && p.splitMode === e.splitMode
    && p.cnyFen === e.cnyFen && p.derivedTotal === e.derivedTotal && p.rateSource === e.rateSource && p.splitCurrency === e.splitCurrency
    && ids.length === Object.keys(e.shares).length
    && ids.every((id) => p.shares[id] === e.shares[id] && p.originalShares?.[id] === e.originalShares?.[id]);
}

function writeShares(id: string, { shares, originalShares }: Parsed): void {
  run('DELETE FROM expense_shares WHERE expense_id = ?', id);
  for (const [userId, fen] of Object.entries(shares)) {
    run('INSERT INTO expense_shares (expense_id, user_id, fen, original_amount) VALUES (?, ?, ?, ?)',
      id, userId, fen, originalShares?.[userId] ?? null);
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
      rate_source, split_currency, derived_total, created_by, updated_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      id, roomId, p.day, p.name, p.category, p.currency, p.amount, p.rateMicro, p.cnyFen, p.payerId, p.splitMode,
      p.rateSource, p.splitCurrency, Number(p.derivedTotal), me.id, me.id, t, t);
    if (!inserted) throw new HttpError(409, 'conflict', 'ID 冲突');
    writeShares(id, p);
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
      payer_id = ?, split_mode = ?, rate_source = ?, split_currency = ?, derived_total = ?, version = version + 1, updated_by = ?, updated_at = ?
      WHERE id = ? AND room_id = ? AND deleted = 0 AND version = ?`,
      p.day, p.name, p.category, p.currency, p.amount, p.rateMicro, p.cnyFen, p.payerId, p.splitMode,
      p.rateSource, p.splitCurrency, Number(p.derivedTotal), me.id, now(), id, roomId, base);
    if (changed === 0) throw new HttpError(409, 'conflict', '对方刚改过这笔账', live(roomId, id));
    writeShares(id, p);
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
  requireParty(existing, userId);
  const { deleted, ...repayment } = existing;
  if (deleted) throw new HttpError(404, 'not_found', '这笔还款已经撤销了');
  return toRepayment(repayment);
}

function requireParty(payment: Pick<Repayment, 'fromId' | 'toId'>, userId: string): void {
  if (payment.fromId !== userId && payment.toId !== userId) {
    throw new HttpError(403, 'forbidden', '只有付款人或收款人可以操作这笔还款');
  }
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
  requireParty({ fromId, toId }, me.id);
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

export function undoRepayment(roomId: string, id: string, userId: string): void {
  const found = one<{ deleted: number; fromId: string; toId: string }>(
    'SELECT deleted, from_id AS fromId, to_id AS toId FROM repayments WHERE id = ? AND room_id = ?', checkId(id), roomId);
  if (!found || found.deleted === 1) return;
  requireParty(found, userId);
  commit(roomId, () => run('UPDATE repayments SET deleted = 1 WHERE id = ? AND room_id = ?', id, roomId));
}
