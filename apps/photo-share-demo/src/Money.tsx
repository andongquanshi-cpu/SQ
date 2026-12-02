// 账本页：总览、账目列表、还款记录
import { useEffect, useRef, useState } from 'react';
import { CATEGORIES, MAX_AMOUNT, computeShares, fenToInput, formatFen, formatYen, parseYuan, parseYen, rateToMicro, suggestRepayments, toCnyFen } from '../shared/money.ts';
import type { RepaymentSuggestion } from '../shared/money.ts';
import { LIMITS } from '../shared/limits.ts';
import { dayFull, who, defaultExpenseDay } from './trip.ts';
import { DiaryIcon, Empty, Sheet, Pills, TripDayField, ConfirmButton, InlineConfirm, useAction, conflictOf, Avatar } from './ui.tsx';
import { ApiFailure, roomApi, newId } from './api.ts';
import { LedgerImagePanel, LedgerImagePicker, LedgerImageRetry, useNewLedgerImage } from './LedgerImage.tsx';
import type { LedgerImageFailure } from './LedgerImage.tsx';
import type { Currency, Expense, ExpenseInput, Repayment, SplitMode, TripSnapshot } from '../shared/types.ts';

const CURRENCY_OPTS = [
  { value: 'CNY' as const, label: '¥ 人民币' },
  { value: 'JPY' as const, label: '¥ 日元' },
];

type Refresh = () => Promise<void>;
type RepaymentForm = (RepaymentSuggestion & { suggestionVersion: number }) | 'manual';

/** startAdding：从首页"记一笔"进来，页面一打开就弹出新建表单。只在打开页面时读一次。 */
export function Money({ snap, refresh, startAdding }: { snap: TripSnapshot; refresh: Refresh; startAdding: boolean }) {
  const [viewingExpense, setViewingExpense] = useState<{ id: string; editing: boolean } | null>(null);
  const [creating, setCreating] = useState(startAdding);
  const [repaying, setRepaying] = useState<RepaymentForm | null>(null);
  const [viewingRepayment, setViewingRepayment] = useState<string | null>(null);

  const archived = Boolean(snap.trip.archivedAt);
  const expenses = [...snap.expenses].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const open = snap.expenses.find((e) => e.id === viewingExpense?.id);
  const repayment = viewingRepayment ? snap.repayments.find((r) => r.id === viewingRepayment) : undefined;
  const suggestions = suggestRepayments(snap.ledger.balances, snap.members.map((m) => m.id));

  // 按天分组
  const byDay = new Map<number, Expense[]>();
  for (const e of expenses) {
    byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);
  }
  const days = [...byDay.keys()].sort((a, b) => b - a);

  return (
    <div className="page">
      <div className="ledger-summary">
        <div className="summary-row">
          <span className="muted">总支出</span>
          <span className="amount-main">{formatFen(snap.ledger.totalFen)}</span>
        </div>
        {snap.members.map((m) => {
          const balance = snap.ledger.balances[m.id] ?? 0;
          return (
            <div className="balance-row" key={m.id}>
              <Avatar name={m.name} me={m.id === snap.me.id} />
              <span>{who(snap, m.id)}</span>
              <span className="small" style={{ marginLeft: 'auto' }}>
                {balance === 0 ? '已结清' : `${balance > 0 ? '应收' : '应付'} ${formatFen(Math.abs(balance))}`}
              </span>
            </div>
          );
        })}
        {!archived && snap.members.length > 1 && (
          <button className="btn small" style={{ marginTop: 12 }} onClick={() => setRepaying('manual')}>登记还款</button>
        )}
      </div>

      {suggestions.length > 0 && (
        <section className="repayment-section">
          <h3 className="section-title">建议还款</h3>
          {!archived && <p className="muted small repayment-intro">实际转账后再登记。</p>}
          {suggestions.map((r) => (
            <div className="repayment-item" key={`${r.fromId}:${r.toId}`}>
              <span className="small">{who(snap, r.fromId)} → {who(snap, r.toId)}</span>
              <span className="repayment-right">
                <span className="small">{formatFen(r.amountFen)}</span>
                {!archived && <button className="link small" onClick={() => setRepaying({ ...r, suggestionVersion: snap.version })}>登记这笔</button>}
              </span>
            </div>
          ))}
        </section>
      )}

      {expenses.length === 0 && <Empty title="还没有账目" hint={archived ? undefined : '可以先记一笔开销'} scene="receipt" />}

      {days.map((day) => (
        <section key={day} className="expense-day">
          <h3 className="day-header">{dayFull(snap.trip, day)}</h3>
          {byDay.get(day)!.map((e) => (
            <button key={e.id} className="expense-card" onClick={() => setViewingExpense({ id: e.id, editing: false })}>
              <div className="expense-main">
                <span className="expense-name">{e.name}</span>
                <span className="muted small">{e.category} · {who(snap, e.payerId)} 付款{e.attachment && ' · 有图片'}</span>
              </div>
              <ExpenseAmounts expense={e} />
            </button>
          ))}
        </section>
      ))}

      {snap.repayments.length > 0 && (
        <section className="repayment-section">
          <h3 className="section-title">还款记录</h3>
          {snap.repayments.map((r) => (
            <RepaymentRow key={r.id} snap={snap} repayment={r} refresh={refresh} onOpen={() => setViewingRepayment(r.id)} />
          ))}
        </section>
      )}

      {!archived && <button type="button" className="fab" onClick={() => setCreating(true)}><DiaryIcon name="plus" />记一笔</button>}

      {open && (viewingExpense?.editing && !archived
        ? <ExpenseEdit key={open.id} snap={snap} expense={open} refresh={refresh}
            onClose={() => setViewingExpense({ id: open.id, editing: false })} onVoid={() => setViewingExpense(null)} />
        : <ExpenseView key={open.id} snap={snap} expense={open} refresh={refresh} onClose={() => setViewingExpense(null)}
            onEdit={archived ? undefined : () => setViewingExpense({ id: open.id, editing: true })} />)}
      {!archived && creating && <ExpenseEdit snap={snap} expense={null} refresh={refresh} onClose={() => setCreating(false)} />}
      {!archived && repaying && <RepaymentSheet snap={snap} initial={repaying} refresh={refresh} onClose={() => setRepaying(null)} />}
      {repayment && <RepaymentView snap={snap} repayment={repayment} refresh={refresh} onClose={() => setViewingRepayment(null)} />}
    </div>
  );
}

/** 还款记了就算、不用对方确认，所以记错了要能撤销。点"撤销"再点"确定撤销"才生效。 */
function RepaymentRow({ snap, repayment: r, refresh, onOpen }: {
  snap: TripSnapshot; repayment: Repayment; refresh: Refresh; onOpen: () => void;
}) {
  const { busy, error, run } = useAction();
  const undo = () => run(async () => { await roomApi(snap.trip.id).undoRepayment(r.id); await refresh(); });
  return (
    <div className="repayment-item">
      <span className="small">{who(snap, r.fromId)} → {who(snap, r.toId)}</span>
      <span className="repayment-right">
        <span className="small">{formatFen(r.amountFen)}</span>
        <button className="link small" type="button" onClick={onOpen}>{r.attachment ? '有图片 · 详情' : '详情'}</button>
        {!snap.trip.archivedAt && <InlineConfirm label="撤销" confirmLabel="确定撤销" onConfirm={undo} disabled={busy} />}
      </span>
      {error && <p className="error small repayment-error">{error}</p>}
    </div>
  );
}

function RepaymentView({ snap, repayment, refresh, onClose }: {
  snap: TripSnapshot; repayment: Repayment; refresh: Refresh; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title="还款详情" onBack={() => { if (!busy) onClose(); }}>
      <p>{who(snap, repayment.fromId)} → {who(snap, repayment.toId)} · {formatFen(repayment.amountFen)}</p>
      <LedgerImagePanel snap={snap} kind="repayments" entryId={repayment.id} attachment={repayment.attachment} refresh={refresh} onBusyChange={setBusy} />
    </Sheet>
  );
}

function ExpenseAmounts({ expense, detail = false }: { expense: Expense; detail?: boolean }) {
  const jpy = expense.currency === 'JPY';
  return (
    <span className={detail ? 'expense-detail-total' : 'expense-values'}>
      <span className="expense-amount">{jpy ? formatYen(expense.amount) : formatFen(expense.cnyFen)}</span>
      {jpy && <span className="muted small">≈ {formatFen(expense.cnyFen)}{detail && ' 人民币'}</span>}
    </span>
  );
}

function ExpenseView({ snap, expense, refresh, onClose, onEdit }: {
  snap: TripSnapshot; expense: Expense; refresh: Refresh; onClose: () => void; onEdit?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title="账目详情" onBack={() => { if (!busy) onClose(); }} action={onEdit && (
      <button type="button" className="link" onClick={onEdit} disabled={busy}>编辑账目</button>
    )}>
      <h3>{expense.name}</h3>
      <p>{dayFull(snap.trip, expense.day)} · {expense.category} · {who(snap, expense.payerId)} 付款</p>
      <ExpenseAmounts expense={expense} detail />
      <div className="custom-split">
        {Object.entries(expense.shares).map(([id, fen]) => (
          <div className="split-row" key={id}>
            <span>{who(snap, id)} 承担</span>
            <span>{formatFen(fen)}</span>
          </div>
        ))}
      </div>
      <LedgerImagePanel snap={snap} kind="expenses" entryId={expense.id} attachment={expense.attachment} refresh={refresh} onBusyChange={setBusy} />
    </Sheet>
  );
}

/** 编辑表单里的值。金额保留输入框里的原文，保存时再解析。 */
interface FormValues {
  day: number; name: string; category: string; currency: Currency; amount: string;
  payerId: string; splitMode: SplitMode; participantIds: string[]; splitUser: string; customShares: Record<string, string>;
}

/** 新记一笔的默认值：旅行中默认今天，日元，自己付、平分。 */
function blankForm(snap: TripSnapshot): FormValues {
  return {
    day: defaultExpenseDay(snap.trip), name: '', category: CATEGORIES[0], currency: 'JPY', amount: '',
    payerId: snap.me.id, splitMode: 'equal', participantIds: snap.members.map((m) => m.id),
    splitUser: snap.me.id, customShares: {},
  };
}

/** 把一笔已有的账填回表单。打开编辑页和遇到版本冲突时都用它，两处填出来的一定一样。 */
function formFrom(e: Expense, snap: TripSnapshot): FormValues {
  // 老账可能为其他人保留零金额，单人承担时从正金额确定承担人。
  const bearer = Object.entries(e.shares).find(([, fen]) => fen > 0)?.[0] ?? snap.me.id;
  return {
    day: e.day, name: e.name, category: e.category, currency: e.currency,
    amount: e.currency === 'CNY' ? fenToInput(e.amount) : String(e.amount),
    payerId: e.payerId, splitMode: e.splitMode, splitUser: e.splitMode === 'one' ? bearer : snap.me.id,
    participantIds: e.splitMode === 'equal' ? Object.keys(e.shares) : snap.members.map((m) => m.id),
    customShares: e.splitMode === 'custom' ? Object.fromEntries(Object.entries(e.shares).map(([id, fen]) => [id, fenToInput(fen)])) : {},
  };
}

function ExpenseEdit({ snap, expense, refresh, onClose, onVoid }: {
  snap: TripSnapshot; expense: Expense | null; refresh: Refresh; onClose: () => void; onVoid?: () => void;
}) {
  const isNew = !expense;
  const api = roomApi(snap.trip.id);
  const [id] = useState(() => expense?.id ?? newId());
  const [form, setForm] = useState(() => (expense ? formFrom(expense, snap) : blankForm(snap)));
  const [base, setBase] = useState(expense);
  const [conflict, setConflict] = useState<Expense | null>(null);
  const [invalid, setInvalid] = useState<{ field: 'name' | 'amount' | 'split'; message: string } | null>(null);
  const [imageFailure, setImageFailure] = useState<LedgerImageFailure | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const amountField = useRef<HTMLInputElement>(null);
  const splitField = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const imageDraft = useNewLedgerImage(snap.trip.id, 'expenses');
  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => {
    setInvalid(null);
    setForm((f) => ({ ...f, [key]: value }));
  };
  const { busy, error, setError, run } = useAction();

  useEffect(() => {
    if (!invalid) return;
    const fields = { name: nameField, amount: amountField, split: splitField };
    fields[invalid.field].current?.focus();
  }, [invalid]);

  useEffect(() => {
    if (conflict || error) feedback.current?.focus();
  }, [conflict, error]);

  // 已有的日元账沿用它记账时的汇率，不跟着房间设置变；新记的、或者从人民币改成日元的，用房间现在的汇率。
  const keepsOwnRate = base?.currency === 'JPY' && form.currency === 'JPY';
  const rate = keepsOwnRate ? base.rate : snap.trip.jpyRate;
  // 和服务端用同一套解析、换算（shared/money.ts），预览的数和最后存下的数一致
  const amountRaw = form.currency === 'CNY' ? parseYuan(form.amount) : parseYen(form.amount);
  const cnyFen = amountRaw === null ? null : toCnyFen(form.currency, amountRaw, rateToMicro(rate));
  const equalSplit = { mode: 'equal' as const, participantIds: form.participantIds };
  const preview = form.splitMode === 'equal' && cnyFen !== null && cnyFen > 0
    ? computeShares(equalSplit, cnyFen, form.payerId, snap.members.map((m) => m.id))
    : null;

  const save = async (confirmedVersion?: number) => {
    if (busy || (conflict && confirmedVersion === undefined)) return;
    setError('');
    if (!form.name.trim()) {
      setInvalid({ field: 'name', message: '请输入账目名称' });
      return;
    }
    if (!amountRaw || amountRaw > MAX_AMOUNT[form.currency] || !cnyFen) {
      const message = !amountRaw
        ? (form.currency === 'CNY' ? '请输入大于 0 的金额，最多两位小数' : '请输入大于 0 的整数日元金额')
        : amountRaw > MAX_AMOUNT[form.currency] ? '金额超过单笔上限' : '这笔日元折算后不足 1 分钱';
      setInvalid({ field: 'amount', message });
      return;
    }

    let split: ExpenseInput['split'];
    if (form.splitMode === 'equal') {
      split = equalSplit;
    } else if (form.splitMode === 'one') {
      split = { mode: 'one', userId: form.splitUser };
    } else {
      const shares: Record<string, number> = {};
      for (const m of snap.members) {
        const text = (form.customShares[m.id] ?? '').trim();
        if (!text) continue;
        const fen = parseYuan(text);
        if (fen === null) {
          setInvalid({ field: 'split', message: `${who(snap, m.id)} 承担的金额最多两位小数` });
          return;
        }
        shares[m.id] = fen;
      }
      split = { mode: 'custom', shares };
    }
    const shares = computeShares(split, cnyFen, form.payerId, snap.members.map((m) => m.id));
    if (!shares.ok) {
      setInvalid({ field: 'split', message: shares.error });
      return;
    }
    setInvalid(null);

    let incomplete: LedgerImageFailure | null = null;
    const ok = await run(async () => {
      const input: ExpenseInput = {
        day: form.day, name: form.name.trim(), category: form.category, currency: form.currency,
        amount: amountRaw, rate: form.currency === 'CNY' ? 1 : rate, payerId: form.payerId, split,
      };
      if (!base) {
        await api.createExpense(id, input);
        incomplete = await imageDraft.save(id);
      } else {
        await api.updateExpense(base.id, input, confirmedVersion ?? base.version).catch(async (e) => {
          const cur = conflictOf<Expense>(e);
          if (cur) {
            setConflict(cur);
            await refresh();
          }
          throw e;
        });
      }
      await refresh();
    });
    if (incomplete) setImageFailure(incomplete);
    else if (ok) onClose();
  };

  const voidExpense = async () => {
    const ok = await run(async () => { await api.voidExpense(id); await refresh(); });
    if (ok) (onVoid ?? onClose)();
  };

  const useLatest = (latest: Expense) => {
    setForm(formFrom(latest, snap));
    setBase(latest);
    setConflict(null);
    setInvalid(null);
    setError('');
  };

  const setShare = (id: string, v: string) => set('customShares', { ...form.customShares, [id]: v });
  const toggleParticipant = (id: string) => set('participantIds', form.participantIds.includes(id)
    ? form.participantIds.filter((m) => m !== id)
    : [...form.participantIds, id]);
  const members = snap.members.map((m) => ({ value: m.id, label: who(snap, m.id) }));

  if (imageFailure) {
    return <LedgerImageRetry snap={snap} kind="expenses" failed={imageFailure} refresh={refresh} onClose={onClose} />;
  }
  return (
    <Sheet title={isNew ? '记一笔' : '编辑账目'} onBack={() => { if (!busy) onClose(); }} backLabel="取消" action={
      <button type="button" className="link" disabled={busy || !!conflict} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</button>
    }>
      {conflict ? (
        <div className="form-conflict" role="alert" tabIndex={-1} ref={feedback}>
          <p>{error || '这笔账已被更新'}。你的填写还在。</p>
          <div className="row">
            <button type="button" className="btn small" disabled={busy}
              onClick={() => useLatest(expense && expense.version > conflict.version ? expense : conflict)}>载入最新内容</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => void save(conflict.version)}>用我的填写保存</button>
          </div>
        </div>
      ) : error && <div className="form-error" role="alert" tabIndex={-1} ref={feedback}>{error}</div>}
      <TripDayField trip={snap.trip} value={form.day} onChange={(v) => set('day', v)} />

      <label className="field req">
        <span>名称</span>
        <input ref={nameField} value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="吃了什么、买了什么"
          maxLength={LIMITS.expenseName} aria-label="名称" aria-invalid={invalid?.field === 'name' || undefined}
          aria-describedby={invalid?.field === 'name' ? 'expense-name-error' : undefined} />
        {invalid?.field === 'name' && <span id="expense-name-error" className="field-error" role="alert">{invalid.message}</span>}
      </label>

      <div className="field">
        <span>类别</span>
        <Pills value={form.category} options={CATEGORIES.map((c) => ({ value: c, label: c }))} onChange={(v) => set('category', v)} label="类别" />
      </div>

      <div className="field req">
        <span>币种</span>
        <Pills value={form.currency} options={CURRENCY_OPTS} onChange={(v) => set('currency', v)} label="币种" />
      </div>

      <label className="field req">
        <span>金额</span>
        <input ref={amountField} type="number" inputMode={form.currency === 'JPY' ? 'numeric' : 'decimal'} value={form.amount}
          onChange={(e) => set('amount', e.target.value)} placeholder="0.00" aria-label="金额" aria-invalid={invalid?.field === 'amount' || undefined}
          aria-describedby={invalid?.field === 'amount' ? 'expense-amount-error' : undefined} />
        {invalid?.field === 'amount' && <span id="expense-amount-error" className="field-error" role="alert">{invalid.message}</span>}
        {form.currency === 'JPY' && cnyFen !== null && cnyFen > 0 && (
          <span className="muted small">≈ ¥{(cnyFen / 100).toFixed(2)} 人民币（汇率 {rate}{keepsOwnRate ? '，记这笔账时的汇率' : ''}）</span>
        )}
      </label>

      <div className="field">
        <span>谁付的</span>
        <Pills value={form.payerId} options={members} onChange={(v) => set('payerId', v)} label="付款人" />
      </div>

      <div className="field">
        <span>怎么分</span>
        <Pills value={form.splitMode} options={[
          { value: 'equal', label: '平分' },
          { value: 'one', label: '一人承担' },
          { value: 'custom', label: '自定义' },
        ]} onChange={(v) => set('splitMode', v)} label="分摊方式" />
      </div>

      <div ref={splitField} tabIndex={-1}>
        {form.splitMode === 'equal' && <div className="field">
          <span>参与平分</span>
          <div className="pills" role="group" aria-label="参与平分">
            {members.map(({ value, label }) => (
              <button type="button" key={value} aria-pressed={form.participantIds.includes(value)} onClick={() => toggleParticipant(value)}>
                {label}
              </button>
            ))}
          </div>
          {preview?.ok && <span className="muted small">{Object.entries(preview.shares).map(([id, fen]) => `${who(snap, id)} ${formatFen(fen)}`).join(' · ')}</span>}
        </div>}

        {form.splitMode === 'one' && <Pills value={form.splitUser} options={members} onChange={(v) => set('splitUser', v)} label="承担人" />}

        {form.splitMode === 'custom' && <div className="custom-split">
          {snap.members.map((m) => (
            <label key={m.id} className="split-row">
              <span>{who(snap, m.id)} 承担（元）</span>
              <input type="number" inputMode="decimal" value={form.customShares[m.id] ?? ''} onChange={(e) => setShare(m.id, e.target.value)} />
            </label>
          ))}
        </div>}
        {invalid?.field === 'split' && <p className="field-error" role="alert">{invalid.message}</p>}
      </div>

      {isNew && (
        <div className="field ledger-image">
          <span>图片备注</span>
          <LedgerImagePicker file={imageDraft.file} label={imageDraft.file ? '重选图片' : '选择图片'}
            disabled={busy} onSelect={imageDraft.choose} />
        </div>
      )}

      {!isNew && (
        <>
          <p className="muted small" style={{ marginTop: 24 }}>
            {who(snap, expense.createdBy)} 记于 {new Date(expense.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </p>
          <ConfirmButton label="作废这笔账" confirmLabel="确定作废" onConfirm={voidExpense} disabled={busy} />
        </>
      )}
    </Sheet>
  );
}

function RepaymentSheet({ snap, initial, refresh, onClose }: { snap: TripSnapshot; initial: RepaymentForm; refresh: Refresh; onClose: () => void }) {
  const manual = initial === 'manual';
  const [id] = useState(newId);
  const [fromId, setFromId] = useState(manual ? snap.me.id : initial.fromId);
  const [toId, setToId] = useState(manual ? snap.members.find((m) => m.id !== snap.me.id)!.id : initial.toId);
  const [amount, setAmount] = useState(manual ? '' : fenToInput(initial.amountFen));
  const [amountError, setAmountError] = useState('');
  const [imageFailure, setImageFailure] = useState<LedgerImageFailure | null>(null);
  const [suggestionExpired, setSuggestionExpired] = useState(false);
  const amountField = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const imageDraft = useNewLedgerImage(snap.trip.id, 'repayments');
  const { busy, error, setError, run } = useAction();
  const members = snap.members.map((m) => ({ value: m.id, label: who(snap, m.id) }));

  useEffect(() => {
    if (error) feedback.current?.focus();
  }, [error]);

  const save = async () => {
    if (busy || suggestionExpired) return;
    const fen = parseYuan(amount);
    if (!fen || fen > MAX_AMOUNT.CNY) {
      setError('');
      setAmountError(fen ? '金额超过单笔上限' : '请输入大于 0 的金额，最多两位小数');
      amountField.current?.focus();
      return;
    }
    setAmountError('');
    let incomplete: LedgerImageFailure | null = null;
    const ok = await run(async () => {
      try {
        await roomApi(snap.trip.id).createRepayment(id, fromId, toId, fen, manual ? undefined : initial.suggestionVersion);
      } catch (e) {
        if (!manual && e instanceof ApiFailure && e.code === 'conflict') {
          setSuggestionExpired(true);
          await refresh();
        }
        throw e;
      }
      incomplete = await imageDraft.save(id);
      await refresh();
    });
    if (incomplete) setImageFailure(incomplete);
    else if (ok) onClose();
  };

  if (imageFailure) {
    return <LedgerImageRetry snap={snap} kind="repayments" failed={imageFailure} refresh={refresh} onClose={onClose} />;
  }
  return (
    <Sheet title="登记还款" onBack={() => { if (!busy) onClose(); }} backLabel="取消" action={
      <button type="button" className="link" disabled={busy || suggestionExpired} onClick={save}>{busy ? '登记中…' : '确认登记'}</button>
    }>
      <p className="muted small repayment-intro">实际转账后再登记，登记后会更新共享账本余额。</p>
      {error && <div className="form-error" role="alert" tabIndex={-1} ref={feedback}>
        <p>{error}</p>
        {suggestionExpired && <button className="btn small" type="button" onClick={onClose}>重新查看还款建议</button>}
      </div>}
      <div className="field">
        <span>付款人</span>
        <Pills value={fromId} options={members} label="还款付款人" onChange={(next) => {
          if (next === toId) setToId(fromId);
          setFromId(next);
        }} />
      </div>
      <div className="field">
        <span>收款人</span>
        <Pills value={toId} options={members.filter((m) => m.value !== fromId)} label="还款收款人" onChange={setToId} />
      </div>

      <label className="field req" style={{ marginTop: 24 }}>
        <span>金额（元）</span>
        <input ref={amountField} type="number" inputMode="decimal" value={amount} placeholder="0.00" aria-label="金额（元）"
          onChange={(e) => { setAmount(e.target.value); setAmountError(''); }} aria-invalid={!!amountError || undefined}
          aria-describedby={amountError ? 'repayment-amount-error' : undefined} />
        {amountError && <span id="repayment-amount-error" className="field-error" role="alert">{amountError}</span>}
      </label>

      <div className="field ledger-image">
        <span>图片备注</span>
        <LedgerImagePicker file={imageDraft.file} label={imageDraft.file ? '重选图片' : '选择图片'}
          disabled={busy || suggestionExpired} onSelect={imageDraft.choose} />
      </div>
    </Sheet>
  );
}
