import {
  CATEGORIES, CURRENCY_NAMES, amountToInput, computeExpense, currencyScale, formatAmount, parseAmount, validRate,
} from '../shared/money.ts';
import type { Currency, Expense, ExpenseInput, SplitMode, TripSnapshot } from '../shared/types.ts';
import { defaultExpenseDay, who } from './trip.ts';

export interface ExpenseForm {
  day: number;
  name: string;
  category: string;
  currency: Currency;
  // 人民币和外币分开保留，切换币种时不会把扣款数字误作原币金额。
  paid: string;
  foreignAmounts: Partial<Record<Currency, string>>;
  showPaid: boolean;
  manualRates: Partial<Record<Currency, string | null>>;
  payerId: string;
  splitMode: SplitMode;
  participantIds: string[];
  splitUser: string;
  splitCurrency: Currency;
  customShares: Partial<Record<Currency, Record<string, string>>>;
}

export function expenseForm(snap: TripSnapshot, expense: Expense | null): ExpenseForm {
  const currency = expense?.currency ?? snap.trip.defaultCurrency;
  const custom = expense?.splitMode === 'custom';
  const splitCurrency = custom ? expense.splitCurrency : currency;
  const actual = expense?.rateSource === 'actual' || currency === 'CNY';
  const bearer = expense?.splitMode === 'one' && Object.entries(expense.shares).find(([, fen]) => fen > 0)?.[0];
  return {
    day: expense?.day ?? defaultExpenseDay(snap.trip), name: expense && expense.name !== expense.category ? expense.name : '',
    category: expense?.category ?? CATEGORIES[0], currency,
    paid: expense && actual && !(currency === 'CNY' && expense.derivedTotal) ? amountToInput('CNY', expense.cnyFen) : '',
    foreignAmounts: expense && currency !== 'CNY' && !expense.derivedTotal ? { [currency]: amountToInput(currency, expense.amount) } : {},
    showPaid: currency !== 'CNY' && actual,
    manualRates: expense?.rateSource === 'manual' ? { [currency]: String(expense.rate) } : {},
    payerId: expense?.payerId ?? snap.me.id, splitMode: expense?.splitMode ?? 'equal', splitUser: bearer || snap.me.id,
    participantIds: expense?.splitMode === 'equal' ? Object.keys(expense.shares) : snap.members.map((m) => m.id),
    splitCurrency,
    customShares: custom ? { [splitCurrency]: Object.fromEntries(Object.entries(expense.originalShares ?? expense.shares)
      .map(([id, amount]) => [id, amountToInput(splitCurrency, amount)])) } : {},
  };
}

export function rateNote(currency: Currency, rate: number, label: string) {
  const scale = currencyScale(currency) === 1 ? 100 : 1;
  return `${label} · ${scale} ${currency} ≈ ${(rate * scale).toLocaleString('zh-CN', { maximumFractionDigits: 6 })} 元`;
}

export function actualRateNote(currency: Currency, amount: number, cnyFen: number) {
  return rateNote(currency, cnyFen * currencyScale(currency) / 100 / amount, '按实付折算');
}

function amountError(currency: Currency) {
  return `${CURRENCY_NAMES[currency]}${currencyScale(currency) === 1 ? '只填整数' : '最多两位小数'}`;
}

/** 预览和提交共用同一份原始输入，换算、分摊和尾差交给共享计算函数处理。 */
export function previewExpense(form: ExpenseForm, snap: TripSnapshot, base: Expense | null) {
  const { currency, splitCurrency, splitMode, payerId } = form;
  const cny = currency === 'CNY';
  const custom = splitMode === 'custom';
  const ids = snap.members.map((m) => m.id);
  const paid = form.paid.trim() ? parseAmount('CNY', form.paid) : 0;
  const foreignText = form.foreignAmounts[currency]?.trim() ?? '';
  const manualRate = form.manualRates[currency] ?? null;
  const details = form.customShares[splitCurrency] ?? {};
  const foreign = foreignText ? parseAmount(currency, foreignText) : 0;
  const hasPaid = cny || !!form.paid.trim();
  const stored = base?.currency === currency && base.rateSource === 'reference';
  const reference = stored ? base.rate : snap.trip.rates[currency];
  const rate = manualRate === null || hasPaid ? reference : Number(manualRate);
  const referenceLabel = stored ? '记账时的参考汇率'
    : snap.trip.fixedCurrencies.includes(currency) ? '房间固定汇率' : `参考汇率（${snap.trip.rateDate}）`;
  const rateLabel = manualRate === null ? referenceLabel : '手动汇率';
  const shares: Record<string, number> = {};
  let sum = 0;
  let issue = '';
  if (custom) {
    for (const id of ids) {
      const text = details[id]?.trim();
      if (!text) continue;
      const amount = parseAmount(splitCurrency, text);
      if (amount === null) {
        issue = `${who(snap, id)}的金额格式不对，${amountError(splitCurrency)}`;
        break;
      }
      shares[id] = amount;
      sum += amount;
    }
  }
  const split: ExpenseInput['split'] = custom ? { mode: 'custom', currency: splitCurrency, shares }
    : splitMode === 'one' ? { mode: 'one', userId: form.splitUser }
      : { mode: 'equal', participantIds: form.participantIds };
  const auto = custom && splitCurrency === currency && !(cny ? form.paid.trim() : foreignText);
  // 只有人民币扣款、没有外币总额或可合计的外币明细时，这笔账按人民币记。
  const onlyPaid = !cny && !foreignText && hasPaid && !auto;
  const unit = onlyPaid ? 'CNY' : currency;
  const amount = unit === 'CNY' ? paid : foreign;
  const input: ExpenseInput = {
    day: form.day, name: form.name.trim(), category: form.category,
    currency: unit, amount: amount ?? 0, rate: unit === 'CNY' ? 1 : rate,
    rateSource: hasPaid ? 'actual' : manualRate === null ? 'reference' : 'manual',
    ...(!cny && !onlyPaid && hasPaid ? { paidFen: paid ?? 0 } : {}),
    payerId, split,
  };
  if (paid === null || (form.paid.trim() && paid === 0)) issue = '实付人民币应大于 0，最多两位小数';
  else if (foreign === null || (foreignText && foreign === 0)) issue = `消费金额应大于 0，${amountError(currency)}`;
  else if (!hasPaid && (!validRate(unit, rate) || (manualRate !== null && !/^\d*(?:\.\d{0,6})?$/.test(manualRate.trim())))) {
    issue = '请填写有效汇率，最多六位小数';
  }
  const result = computeExpense(input, ids);
  // 明细尚未填平时也显示总额，并提供准确的人民币差额。
  const total = result.ok ? result : computeExpense({ ...input, split: { mode: 'one', userId: payerId } }, ids);
  const target = splitCurrency === unit ? input.amount : splitCurrency === 'CNY' && total.ok ? total.cnyFen : 0;
  const delta = !issue && custom && target > 0 ? target - sum : 0;
  const empty = ids.filter((id) => !details[id]?.trim());
  const fill = delta > 0 && empty.length === 1 ? { id: empty[0], value: amountToInput(splitCurrency, delta) } : null;
  if (!issue && delta) issue = (delta > 0 ? '还差 ' : '多填了 ') + formatAmount(splitCurrency, Math.abs(delta));
  if (!issue && !result.ok) {
    issue = !input.amount && !auto ? '请填写消费金额' : auto && !sum ? '填入每人的消费金额就能自动合计' : result.error;
  }
  let note = '';
  if (result.ok && !issue) {
    if (!hasPaid) note = rateNote(unit, rate, rateLabel);
    else if (unit !== 'CNY') note = actualRateNote(unit, result.amount, result.cnyFen);
    else if (custom && splitCurrency !== 'CNY') note = actualRateNote(splitCurrency, sum, result.cnyFen);
    else if (onlyPaid) note = '未填写外币总额，将按人民币实付记账';
  }
  const pristine = !foreignText && !form.paid.trim() && (!custom || empty.length === ids.length) && manualRate === null;
  return { input, issue, rate, rateLabel, hasPaid, sum, fill, note, auto, pristine,
    totalFen: total.ok && paid !== null && foreign !== null && !(!paid && form.paid.trim()) ? total.cnyFen : null,
    shares: result.ok && !issue ? result.shares : null };
}
