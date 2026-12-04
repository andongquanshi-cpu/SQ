import type { Currency, Expense, ExpenseInput, Ledger, RateSource, Repayment, SplitInput } from './types.ts';

export const CATEGORIES = ['餐饮', '交通', '住宿', '门票', '购物', '其他'] as const;
export const CURRENCIES = ['CNY', 'JPY', 'KRW', 'THB', 'USD', 'EUR', 'HKD'] as const;
export const CURRENCY_NAMES: Record<Currency, string> = {
  CNY: '人民币', JPY: '日元', KRW: '韩元', THB: '泰铢', USD: '美元', EUR: '欧元', HKD: '港币',
};
// ECB 欧元参考价的离线快照。服务器优先使用最新成功获取的报价。
export const DEFAULT_RATE_DATE = '2026-12-02';
export function crossRates(perEuro: Record<Currency, number>): Record<Currency, number> {
  return Object.fromEntries(CURRENCIES.map(code => [code, rateToMicro(perEuro.CNY / perEuro[code]) / 1e6])) as Record<Currency, number>;
}
export const DEFAULT_RATES = crossRates({
  CNY: 7.2306, JPY: 175.17, KRW: 1441.01, THB: 36.970, USD: 1.0856, EUR: 1, HKD: 8.5072,
});
export const MAX_AMOUNT: Record<Currency, number> = {
  CNY: 100_000_000, JPY: 100_000_000, KRW: 999_999_999, THB: 1_000_000_000,
  USD: 100_000_000, EUR: 100_000_000, HKD: 200_000_000,
};
export function currencyScale(currency: Currency): number {
  return currency === 'JPY' || currency === 'KRW' ? 1 : 100;
}
export function rateToMicro(rate: number): number {
  return Math.round(rate * 1_000_000);
}
export function validRate(currency: Currency, rate: number): boolean {
  if (!Number.isFinite(rate)) return false;
  if (currency === 'CNY') return rate === 1;
  return rate >= 0.000001 && rate <= 100 && Math.abs(rateToMicro(rate) / 1e6 - rate) < 1e-12;
}
export function parseAmount(currency: Currency, text: string): number | null {
  const value = text.trim().replaceAll('，', ',');
  if (value.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d{0,2})?$/.test(value)) return null;
  if (/\s/.test(value)) return null;
  return currencyScale(currency) === 1 ? parseYen(value) : parseYuan(value);
}
export function amountToInput(currency: Currency, amount: number): string {
  return currencyScale(currency) === 1 ? String(amount) : fenToInput(amount);
}
export function formatAmount(currency: Currency, amount: number): string {
  if (currency === 'CNY') return formatFen(amount);
  return (amount / currencyScale(currency)).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ' + CURRENCY_NAMES[currency];
}

/** 正整数有理数四舍五入，先乘后除时不损失精度。 */
function rounded(numerator: bigint, denominator: bigint): number {
  return Number((numerator + denominator / 2n) / denominator);
}
export function toCnyFen(currency: Currency, amount: number, rateMicro: number): number {
  return currency === 'CNY' ? amount : rounded(BigInt(amount) * BigInt(rateMicro), BigInt(currencyScale(currency) * 10_000));
}

type Calculation = Pick<ExpenseInput, 'currency' | 'amount' | 'rate' | 'paidFen' | 'rateSource' | 'payerId' | 'split'>;
type Calculated = Pick<Expense, 'amount' | 'cnyFen' | 'shares' | 'splitCurrency' | 'originalShares' | 'rateSource'> & { rateMicro: number };
type ExpenseResult = ({ ok: true } & Calculated) | { ok: false; error: string };

/** 按小票原币整数比例分配实付分数。余数相同则按加入顺序分配。 */
function proportionalShares(participants: string[], weights: Record<string, number>, sum: number, fen: number) {
  let left = fen;
  const fractions = participants.map(id => {
    const product = BigInt(weights[id]) * BigInt(fen);
    const share = Number(product / BigInt(sum));
    left -= share;
    return { id, share, remainder: Number(product % BigInt(sum)) };
  });
  const byRemainder = [...fractions].sort((a,b) => b.remainder - a.remainder);
  for (let i = 0; i < left; i++) byRemainder[i].share++;
  return Object.fromEntries(fractions.map(({ id, share }) => [id, share]));
}

export function computeExpense(input: Calculation, memberIds: string[]): ExpenseResult {
  const { currency, split, paidFen, payerId } = input;
  const fail = (error: string) => ({ ok: false as const, error });
  if (!CURRENCIES.includes(currency)) return fail('请选择消费币种');
  if (!memberIds.includes(payerId)) return fail('付款人不是这趟旅行的成员');
  const splitCurrency = split.mode === 'custom' ? split.currency ?? 'CNY' : 'CNY';
  if (!CURRENCIES.includes(splitCurrency) || (currency !== 'CNY' && splitCurrency !== 'CNY' && splitCurrency !== currency)) {
    return fail('请按消费币种或人民币分摊');
  }
  let sum = 0;
  if (split.mode === 'custom') {
    for (const [id, value] of Object.entries(split.shares)) {
      if (!memberIds.includes(id)) return fail('承担的人不在这个房间');
      if (!Number.isSafeInteger(value) || value < 0) return fail('请检查每个人的消费金额');
      sum += value;
    }
    // 老日元账可能折合超过人民币单笔上限，仍允许按原来的人民币明细回填。
    if (!Number.isSafeInteger(sum) || !sum || (splitCurrency !== 'CNY' && sum > MAX_AMOUNT[splitCurrency])) {
      return fail('请检查分摊合计金额');
    }
  }
  const amount = input.amount === 0 && split.mode === 'custom' && splitCurrency === currency ? sum : input.amount;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_AMOUNT[currency]) return fail('请检查消费金额和单笔上限');
  if (paidFen !== undefined && (currency === 'CNY' || !Number.isSafeInteger(paidFen) || paidFen <= 0 || paidFen > MAX_AMOUNT.CNY)) {
    return fail('请检查人民币实付金额');
  }
  const actual = currency === 'CNY' || paidFen !== undefined;
  const rateSource: RateSource = actual ? 'actual' : input.rateSource ?? 'reference';
  if (!actual && (rateSource === 'actual' || !validRate(currency, input.rate))) return fail('请填写实付金额或有效汇率');
  const rateMicro = currency === 'CNY' ? 1_000_000 : paidFen === undefined ? rateToMicro(input.rate)
    : Math.max(1, rounded(BigInt(paidFen) * BigInt(currencyScale(currency) * 10_000), BigInt(amount)));
  const cnyFen = paidFen ?? toCnyFen(currency, amount, rateMicro);
  if (cnyFen < 1) return fail('换算后不足 1 分钱');
  if (cnyFen > MAX_AMOUNT.CNY && !(currency === 'JPY' && rateMicro <= 1_000_000)) {
    return fail('折算后超过人民币单笔上限');
  }
  const base = { amount, rateMicro, cnyFen, splitCurrency, rateSource };
  if (split.mode === 'custom' && splitCurrency !== 'CNY') {
    if (currency !== 'CNY' && sum !== amount) return fail('明细合计应为 ' + formatAmount(currency, amount));
    const ids = memberIds.filter(id => Object.hasOwn(split.shares, id));
    const shares = proportionalShares(ids, split.shares, sum, cnyFen);
    return { ok: true, ...base, shares, originalShares: { ...split.shares } };
  }
  const result = computeShares(split, cnyFen, payerId, memberIds);
  return result.ok ? { ...result, ...base, originalShares: null } : result;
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
