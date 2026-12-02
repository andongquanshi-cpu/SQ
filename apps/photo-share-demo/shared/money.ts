// 金额和账本的计算规则。服务端和前端共用这一份，两边算出来的数一定一样。
// 金额都是整数：人民币用"分"，日元用"元"。汇率在内部存成"微元"：1 日元 = rateMicro / 1,000,000 元，避免小数误差。
import type { Currency, Expense, Ledger, Repayment, SplitInput } from './types.ts';

export const CATEGORIES = ['餐饮', '交通', '住宿', '门票', '购物', '其他'] as const;
/** 单笔上限：100 万元，或 1 亿日元。 */
export const MAX_AMOUNT: Record<Currency, number> = { CNY: 100_000_000, JPY: 100_000_000 };
/** 汇率范围：1 日元 = 0.001 元到 1 元。 */
export const MIN_RATE_MICRO = 1_000;
export const MAX_RATE_MICRO = 1_000_000;

export function rateToMicro(rate: number): number {
  return Math.round(rate * 1_000_000);
}

/** 原币金额换成人民币分。日元按汇率换算，四舍五入到分。 */
export function toCnyFen(currency: Currency, amount: number, rateMicro: number): number {
  return currency === 'CNY' ? amount : Math.round((amount * rateMicro) / 10_000);
}

/** 名单按加入顺序排列。尾差由参与分摊的付款人承担，代付时由最早加入的参与人承担。 */
function equalShares(totalFen: number, payerId: string, participantIds: string[]): Record<string, number> {
  const base = Math.floor(totalFen / participantIds.length);
  const shares = Object.fromEntries(participantIds.map((id) => [id, base]));
  const extraTo = participantIds.includes(payerId) ? payerId : participantIds[0];
  shares[extraTo] += totalFen % participantIds.length;
  return shares;
}

export type ShareResult = { ok: true; shares: Record<string, number> } | { ok: false; error: string };

/** 按分摊方式算出每个人承担多少分。合计一定等于 totalFen，否则返回错误。 */
export function computeShares(split: SplitInput, totalFen: number, payerId: string, memberIds: string[]): ShareResult {
  if (memberIds.length === 0) return { ok: false, error: '房间里还没有成员' };
  if (split.mode === 'equal') {
    const selected = new Set(split.participantIds);
    if (selected.size === 0) return { ok: false, error: '至少选择一位平分成员' };
    if (selected.size !== split.participantIds.length || split.participantIds.some((id) => !memberIds.includes(id))) {
      return { ok: false, error: '平分成员不对，请重新选择' };
    }
    return { ok: true, shares: equalShares(totalFen, payerId, memberIds.filter((id) => selected.has(id))) };
  }
  if (split.mode === 'one') {
    if (!memberIds.includes(split.userId)) return { ok: false, error: '承担的人不在这个房间' };
    return { ok: true, shares: { [split.userId]: totalFen } };
  }
  const amounts = Object.entries(split.shares);
  if (amounts.some(([id]) => !memberIds.includes(id))) return { ok: false, error: '承担的人不在这个房间' };
  let sum = 0;
  for (const [, fen] of amounts) {
    if (!Number.isSafeInteger(fen) || fen < 0) return { ok: false, error: '每个人承担的金额要填对' };
    sum += fen;
  }
  if (sum !== totalFen) return { ok: false, error: `分摊金额合计要等于 ${formatFen(totalFen)}` };
  return { ok: true, shares: Object.fromEntries(amounts) };
}

/**
 * 账本：总支出，以及每个人的净额。
 * 净额 = 垫付的钱 − 自己承担的钱 + 还给别人的钱 − 收到的还款。正数表示别人还欠他，负数表示他还欠别人。
 */
export function computeLedger(expenses: Expense[], repayments: Repayment[], memberIds: string[]): Ledger {
  const balances: Record<string, number> = Object.fromEntries(memberIds.map((id) => [id, 0]));
  const add = (id: string, fen: number) => { balances[id] = (balances[id] ?? 0) + fen; };
  let totalFen = 0;
  for (const e of expenses) {
    totalFen += e.cnyFen;
    add(e.payerId, e.cnyFen);
    for (const [id, fen] of Object.entries(e.shares)) add(id, -fen);
  }
  for (const r of repayments) {
    add(r.fromId, r.amountFen);
    add(r.toId, -r.amountFen);
  }
  return { totalFen, balances };
}

export type RepaymentSuggestion = Pick<Repayment, 'fromId' | 'toId' | 'amountFen'>;

/** 按房间成员顺序配对每位应付和应收成员，生成这次计算的建议。 */
export function suggestRepayments(netAmounts: Ledger['balances'], memberIds: string[]): RepaymentSuggestion[] {
  const balances = memberIds.map((id) => ({ id, fen: netAmounts[id] ?? 0 }));
  const debtors = balances.filter(({ fen }) => fen < 0);
  const creditors = balances.filter(({ fen }) => fen > 0);
  const suggestions: RepaymentSuggestion[] = [];
  let creditorIndex = 0;
  for (const debtor of debtors) {
    while (debtor.fen < 0 && creditorIndex < creditors.length) {
      const creditor = creditors[creditorIndex];
      const amountFen = Math.min(-debtor.fen, creditor.fen);
      suggestions.push({ fromId: debtor.id, toId: creditor.id, amountFen });
      debtor.fen += amountFen;
      creditor.fen -= amountFen;
      if (creditor.fen === 0) creditorIndex += 1;
    }
  }
  return suggestions;
}

/** 12345 分 → "¥123.45"，12300 分 → "¥123"。 */
export function formatFen(fen: number): string {
  const abs = Math.abs(fen);
  const cents = abs % 100;
  const yuan = Math.floor(abs / 100).toLocaleString('en-US');
  return `${fen < 0 ? '-' : ''}¥${yuan}${cents ? `.${String(cents).padStart(2, '0')}` : ''}`;
}

export function formatYen(yen: number): string {
  return `${yen.toLocaleString('en-US')} 日元`;
}

/** 输入框里的 "12.5" → 1250 分。最多两位小数，格式不对返回 null。 */
export function parseYuan(text: string): number | null {
  const m = /^(\d{1,9})(?:\.(\d{0,2}))?$/.exec(text.replace(/[,\s]/g, ''));
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

/** 输入框里的 "3,200" → 3200 日元。只接受整数，格式不对返回 null。 */
export function parseYen(text: string): number | null {
  const m = /^(\d{1,9})$/.exec(text.replace(/[,\s]/g, ''));
  return m ? Number(m[1]) : null;
}

/** 1250 分 → "12.5"，用来把已有金额填回输入框。 */
export function fenToInput(fen: number): string {
  const cents = fen % 100;
  return `${Math.floor(fen / 100)}${cents ? `.${String(cents).padStart(2, '0').replace(/0$/, '')}` : ''}`;
}
