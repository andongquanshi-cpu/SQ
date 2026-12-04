// 个人承担与结算只看本人，旅行账单仍由房间成员共享。
import { useEffect, useRef, useState } from 'react';
import { CATEGORIES, CURRENCIES, CURRENCY_NAMES, MAX_AMOUNT, amountToInput, currencyScale, fenToInput, formatAmount, formatFen, parseYuan, suggestRepayments } from '../shared/money.ts';
import type { RepaymentSuggestion } from '../shared/money.ts';
import { LIMITS } from '../shared/limits.ts';
import { allDays, dayFull, who } from './trip.ts';
import { DiaryIcon, Empty, FrogIcon, Sheet, Pills, ConfirmButton, InlineConfirm, useAction, conflictOf } from './ui.tsx';
import { ApiFailure, roomApi, newId } from './api.ts';
import { LedgerImagePanel, LedgerImagePicker, LedgerImageRetry, useNewLedgerImage } from './LedgerImage.tsx';
import type { LedgerImageFailure } from './LedgerImage.tsx';
import type { Currency, Expense, Repayment, TripSnapshot } from '../shared/types.ts';
import { actualRateNote, expenseForm, previewExpense, rateNote, type ExpenseForm } from './expense-form.ts';
import './expense.css';

type Refresh = () => Promise<void>;
type RepaymentForm = { version: number; suggestion?: RepaymentSuggestion };

/** startAdding：从首页"记一笔"进来，页面一打开就弹出新建表单。只在打开页面时读一次。 */
export function Money({ snap, refresh, startAdding }: { snap: TripSnapshot; refresh: Refresh; startAdding: boolean }) {
  const [viewingExpense, setViewingExpense] = useState<{ id: string; editing: boolean } | null>(null);
  const [creating, setCreating] = useState(startAdding);
  const [repaying, setRepaying] = useState<RepaymentForm | null>(null);
  const [viewingRepayment, setViewingRepayment] = useState<string | null>(null);

  const archived = Boolean(snap.trip.archivedAt);
  const expenses = [...snap.expenses].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const me = snap.me.id;
  const spending = expenses.reduce((sum, expense) => sum + (expense.shares[me] ?? 0), 0);
  const hasEstimates = expenses.some((expense) => expense.rateSource !== 'actual' && expense.shares[me] > 0);
  const involvesMe = (payment: RepaymentSuggestion) => payment.fromId === me || payment.toId === me;
  const repayments = snap.repayments.filter(involvesMe).reverse();
  const open = snap.expenses.find((e) => e.id === viewingExpense?.id);
  const repayment = viewingRepayment ? repayments.find((r) => r.id === viewingRepayment) : undefined;
  // 旧快照需先做全员净额配对，再筛选本人，避免不同成员看到不一致的转账方向。
  const suggestions = (snap.suggestions ?? suggestRepayments(snap.ledger.balances, snap.members.map((m) => m.id))).filter(involvesMe);
  const settlementEstimate = suggestions.length > 0 && expenses.some((e) =>
    e.rateSource !== 'actual' && (e.payerId === me ? e.cnyFen > (e.shares[me] ?? 0) : e.shares[me] > 0));

  // 按天分组
  const byDay = new Map<number, Expense[]>();
  for (const e of expenses) {
    const entries = byDay.get(e.day) ?? [];
    entries.push(e);
    byDay.set(e.day, entries);
  }
  const days = [...byDay.keys()].sort((a, b) => b - a);

  return (
    <div className="page money-page">
      <section className="my-spending">
        <div>
          <h2>我的消费{hasEstimates && <span className="muted small"> · 含估算</span>}</h2>
          <strong>{formatFen(spending)}</strong>
        </div>
        {expenses.length > 0 && <FrogIcon scene="receipt" size={50} />}
      </section>

      {snap.members.length > 1 && (
        <section className="my-settlements">
          <div className="ledger-heading">
            <h2>待结算</h2>
            {!suggestions.length && <span className="muted small">{repayments.length > 0 ? '已结清' : '暂无待结算'}</span>}
            {!archived && <button type="button" className="link manual-repayment"
              onClick={() => setRepaying({ version: snap.version })}>登记还款</button>}
          </div>
          {suggestions.map((r) => {
            const outgoing = r.fromId === me;
            return (
              <div className="settlement-row" key={`${r.fromId}:${r.toId}`}>
                <span>{who(snap, r.fromId)} 应付给 {who(snap, r.toId)}</span>
                <strong>{formatFen(r.amountFen)}</strong>
                {!archived && <button type="button" className="link"
                  onClick={() => setRepaying({ version: snap.version, suggestion: r })}>
                  {outgoing ? '登记已付' : '登记已收'}
                </button>}
              </div>
            );
          })}
          {settlementEstimate && <p className="muted small">结算金额含估算，转账前请核对实际扣款。</p>}
        </section>
      )}

      {expenses.length === 0 && <Empty scene="receipt" title="还没有支出" />}

      {days.length > 0 && <h2 className="ledger-list-title">账单明细</h2>}
      {days.map((day) => (
        <section key={day} className="expense-day">
          <h3 className="day-header">{dayFull(snap.trip, day)}</h3>
          {byDay.get(day)!.map((e) => {
            const share = e.shares[me] ?? 0;
            const participated = Object.hasOwn(e.shares, me) && (e.splitMode !== 'one' || share > 0);
            const advanced = e.payerId === me && share < e.cnyFen;
            return (
              <button type="button" key={e.id} className="expense-card" data-unrelated={!participated && e.payerId !== me}
                onClick={() => setViewingExpense({ id: e.id, editing: false })}>
                <span className="expense-main">
                  <span className="expense-name">{e.name}</span>
                  <span className="muted small">{e.name !== e.category && e.category + ' · '}{advanced ? '我垫付' : who(snap, e.payerId) + '付款'}{e.attachment && ' · 有图片'}</span>
                </span>
                <ExpenseAmounts expense={e} myShare={participated ? share : undefined} />
              </button>
            );
          })}
        </section>
      ))}

      {repayments.length > 0 && (
        <section className="repayment-section">
          <h2>我的还款记录</h2>
          {repayments.map((r) => (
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
    <Sheet title="还款详情" className="journal-sheet repayment-sheet" onBack={() => { if (!busy) onClose(); }}>
      <p>{who(snap, repayment.fromId)} → {who(snap, repayment.toId)} · {formatFen(repayment.amountFen)}</p>
      <LedgerImagePanel snap={snap} kind="repayments" entryId={repayment.id} attachment={repayment.attachment} refresh={refresh} onBusyChange={setBusy} />
    </Sheet>
  );
}

function ExpenseAmounts({ expense, detail = false, myShare }: { expense: Expense; detail?: boolean; myShare?: number }) {
  const foreign = expense.currency !== 'CNY';
  const estimate = expense.rateSource !== 'actual';
  const originalTotal = expense.originalShares && Object.values(expense.originalShares).reduce((sum, n) => sum + n, 0);
  const note = foreign
    ? estimate ? rateNote(expense.currency, expense.rate, expense.rateSource === 'manual' ? '手动汇率' : '记账时的参考汇率')
      : actualRateNote(expense.currency, expense.amount, expense.cnyFen)
    : originalTotal ? actualRateNote(expense.splitCurrency, originalTotal, expense.cnyFen) : '';
  return (
    <span className={detail ? 'expense-detail-total' : 'expense-values'}>
      <span className="expense-amount">{foreign ? formatAmount(expense.currency, expense.amount) : formatFen(expense.cnyFen)}</span>
      {foreign && <span className="muted small">{estimate ? '≈ ' : '实付 '}{formatFen(expense.cnyFen)}</span>}
      {!foreign && !!originalTotal && <span className="muted small">按{CURRENCY_NAMES[expense.splitCurrency]}分摊</span>}
      {!detail && <span className="my-expense-share small">{myShare === undefined
        ? '未参与分摊' : '我承担 ' + (estimate ? '≈ ' : '') + formatFen(myShare)}</span>}
      {detail && note && <span className="muted small">{note}</span>}
    </span>
  );
}

function ExpenseView({ snap, expense, refresh, onClose, onEdit }: {
  snap: TripSnapshot; expense: Expense; refresh: Refresh; onClose: () => void; onEdit?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title="账目详情" className="journal-sheet expense-sheet expense-details" onBack={() => { if (!busy) onClose(); }} action={onEdit && (
      <button type="button" className="link" onClick={onEdit} disabled={busy}>编辑账目</button>
    )}>
      <div className="expense-row"><h3>{expense.name}</h3><FrogIcon scene="receipt" size={40} /></div>
      <p className="muted small">{dayFull(snap.trip, expense.day)} · {expense.name !== expense.category && expense.category + ' · '}{who(snap, expense.payerId)} 付款</p>
      <ExpenseAmounts expense={expense} detail />
      <div className="expense-label">{{ equal: '平分', one: '一人承担', custom: '自定义分摊' }[expense.splitMode]}</div>
      {Object.entries(expense.shares).map(([id, fen]) => (
        <div className="expense-share" key={id}>
          <span>{who(snap, id)} 承担
            {expense.originalShares?.[id] !== undefined && <small>{formatAmount(expense.splitCurrency, expense.originalShares[id])}</small>}
          </span>
          <strong>{expense.rateSource !== 'actual' && '≈ '}{formatFen(fen)}</strong>
        </div>
      ))}
      <LedgerImagePanel snap={snap} kind="expenses" entryId={expense.id} attachment={expense.attachment} refresh={refresh} onBusyChange={setBusy} />
    </Sheet>
  );
}

function CurrencyField({ value, onChange, primary }: {
  value: Currency; onChange: (currency: Currency) => void; primary?: Currency;
}) {
  return (
    <select aria-label={primary ? '分摊币种' : '消费币种'} value={value} onChange={(event) => onChange(event.target.value as Currency)}>
      {CURRENCIES.filter((unit) => !primary || primary === 'CNY' || unit === primary || unit === 'CNY').map((unit) => (
        <option key={unit} value={unit}>{CURRENCY_NAMES[unit]} {unit}</option>
      ))}
    </select>
  );
}

function ExpenseEdit({ snap, expense, refresh, onClose, onVoid }: {
  snap: TripSnapshot; expense: Expense | null; refresh: Refresh; onClose: () => void; onVoid?: () => void;
}) {
  const api = roomApi(snap.trip.id);
  const [id] = useState(() => expense?.id ?? newId());
  const [form, setForm] = useState(() => expenseForm(snap, expense));
  const [base, setBase] = useState(expense);
  const [conflict, setConflict] = useState<Expense | null>(null);
  const [imageFailure, setImageFailure] = useState<LedgerImageFailure | null>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const imageDraft = useNewLedgerImage(snap.trip.id, 'expenses');
  const { busy, error, setError, run } = useAction();
  const patch = (changes: Partial<ExpenseForm>) => setForm((f) => ({ ...f, ...changes }));
  const { currency, splitCurrency, splitMode } = form;
  const cny = currency === 'CNY';
  const custom = splitMode === 'custom';
  const manualRate = form.manualRates[currency] ?? null;
  const details = form.customShares[splitCurrency] ?? {};
  const setRate = (value: string | null) => patch({ manualRates: { ...form.manualRates, [currency]: value } });
  const preview = previewExpense(form, snap, base);
  const automaticTotal = preview.auto && preview.sum > 0 ? amountToInput(currency, preview.sum) : '';
  const amountText = cny ? form.paid : form.foreignAmounts[currency] ?? '';
  const members = snap.members.map((m) => ({ value: m.id, label: who(snap, m.id) }));
  const setShare = (id: string, value: string) => patch({
    customShares: { ...form.customShares, [splitCurrency]: { ...details, [id]: value } },
  });
  const toggleParticipant = (id: string) => patch({ participantIds: form.participantIds.includes(id)
    ? form.participantIds.filter((m) => m !== id) : [...form.participantIds, id] });
  const chooseCurrency = (next: Currency) => {
    patch({
      currency: next, showPaid: next !== 'CNY' && !!form.paid.trim(),
      splitCurrency: custom && (next === 'CNY' || (splitCurrency === 'CNY' && Object.values(details).some((text) => text.trim())))
        ? splitCurrency : next,
    });
  };

  useEffect(() => {
    if (conflict || error) feedback.current?.focus();
  }, [conflict, error]);

  const save = async (confirmedVersion?: number) => {
    if (busy || preview.issue || (conflict && confirmedVersion === undefined)) return;
    setError('');
    let incomplete: LedgerImageFailure | null = null;
    const ok = await run(async () => {
      if (!base) {
        await api.createExpense(id, preview.input);
        incomplete = await imageDraft.save(id);
      } else {
        await api.updateExpense(base.id, preview.input, confirmedVersion ?? base.version).catch(async (e) => {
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
    setForm(expenseForm(snap, latest));
    setBase(latest);
    setConflict(null);
    setError('');
  };

  if (imageFailure) {
    return <LedgerImageRetry snap={snap} kind="expenses" failed={imageFailure} refresh={refresh} onClose={onClose} />;
  }
  return (
    <Sheet className="journal-sheet expense-sheet" title={expense ? '编辑账目' : '记一笔'} onBack={() => { if (!busy) onClose(); }} backLabel="取消" action={
      <button type="button" className="link" disabled={busy || !!conflict || !!preview.issue} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</button>
    }>
      {conflict ? (
        <div className="form-conflict" role="alert" tabIndex={-1} ref={feedback}>
          <p>{error || '这笔账已被更新'}。你的填写还在。</p>
          <div className="row">
            <button type="button" className="btn small" disabled={busy}
              onClick={() => useLatest(expense && expense.version > conflict.version ? expense : conflict)}>载入最新内容</button>
            <button type="button" className="btn small" disabled={busy || !!preview.issue} onClick={() => void save(conflict.version)}>用我的填写保存</button>
          </div>
        </div>
      ) : error && <div className="form-error" role="alert" tabIndex={-1} ref={feedback}>{error}</div>}

      <div className="expense-row expense-amount-row">
        <input inputMode={currencyScale(currency) === 1 ? 'numeric' : 'decimal'} value={amountText}
          className={(amountText || automaticTotal).length >= 8 ? 'expense-long-amount' : undefined}
          onChange={(event) => patch(cny ? { paid: event.target.value } : { foreignAmounts: { ...form.foreignAmounts, [currency]: event.target.value } })}
          aria-label={cny ? '实付人民币' : '消费金额'} placeholder={automaticTotal || (preview.auto ? '自动合计' : cny ? '实付人民币' : '消费金额')} />
        {automaticTotal && <small className="muted expense-auto">自动合计</small>}
        <CurrencyField value={currency} onChange={chooseCurrency} />
      </div>
      <div className="expense-row expense-rate-hint">
        {cny ? <span className="muted">{custom && splitCurrency !== 'CNY' ? '按每个人的外币消费占比分配实付金额' : '按实际扣款记账'}</span>
          : preview.hasPaid ? <span className="muted">按人民币实付结算</span>
          : manualRate === null ? (
            <button type="button" className="link expense-text-action" onClick={() => setRate(String(preview.rate))}>
              {preview.rateLabel} {preview.rate} · 修改汇率
            </button>
          ) : <span className="muted">仅调整这笔账的汇率</span>}
        {!cny && !form.showPaid && <button type="button" className="link expense-text-action" onClick={() => patch({ showPaid: true })}>填写实付人民币</button>}
      </div>
      {!cny && form.showPaid && (
        <div className="expense-row expense-extra">
          <span className="expense-label">实付人民币</span><span>¥</span>
          <input autoFocus={!expense} inputMode="decimal" value={form.paid} aria-label="实付人民币" onChange={(e) => patch({ paid: e.target.value })} />
          <button type="button" className="link expense-text-action" onClick={() => patch({ showPaid: false, paid: '' })}>{form.paid ? '移除' : '收起'}</button>
        </div>
      )}
      {!cny && !preview.hasPaid && manualRate !== null && (
        <div className="expense-row expense-extra">
          <span>1 {currency} =</span>
          <input autoFocus={!expense} inputMode="decimal" value={manualRate} aria-label="手动汇率" onChange={(e) => setRate(e.target.value)} />
          <span>元</span>
          <button type="button" className="link expense-text-action" onClick={() => setRate(null)}>恢复</button>
        </div>
      )}

      <label className="expense-row expense-block">
        <span className="expense-label">谁付的</span>
        <select aria-label="谁付的" value={form.payerId} onChange={(event) => patch({ payerId: event.target.value })}>
          {members.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <div className="expense-block expense-split-mode">
        <span className="expense-label">怎么分</span>
        <Pills value={splitMode} options={[
          { value: 'equal', label: '平分' }, { value: 'one', label: '一人承担' }, { value: 'custom', label: '自定义' },
        ]} onChange={(value) => patch({ splitMode: value })} label="分摊方式" />
      </div>
      <div className="expense-block expense-members">
        <div className="expense-row">
          <span className="expense-label">{{ equal: '参与平分', one: '谁承担', custom: '每人消费' }[splitMode]}</span>
          {custom && <CurrencyField primary={currency} value={splitCurrency} onChange={(value) => patch({ splitCurrency: value })} />}
        </div>
        {splitMode === 'equal' && <div className="pills" role="group" aria-label="参与平分">
          {members.map(({ value, label }) => (
            <button type="button" key={value} aria-pressed={form.participantIds.includes(value)} onClick={() => toggleParticipant(value)}>
              {label}
            </button>
          ))}
        </div>}
        {splitMode === 'one' && <Pills value={form.splitUser} options={members} onChange={(value) => patch({ splitUser: value })} label="承担人" />}
        <div className="expense-breakdown">
          {members.map(({ value, label }) => {
            if (!custom && !(splitMode === 'one' ? form.splitUser === value : form.participantIds.includes(value))) return null;
            return (
              <div className={custom ? 'expense-share custom' : 'expense-share'} key={value}>
                <span>{label}</span>
                {custom && <label>
                  <input inputMode={currencyScale(splitCurrency) === 1 ? 'numeric' : 'decimal'} aria-label={label + '的消费'} placeholder="0"
                    value={details[value] ?? ''} onChange={(e) => setShare(value, e.target.value)} />
                  <small>{splitCurrency}</small>
                </label>}
                <output>{preview.shares ? (preview.hasPaid ? '' : '≈ ') + formatFen(preview.shares[value] ?? 0) : '—'}</output>
              </div>
            );
          })}
        </div>
        <div className="expense-summary" aria-live="polite">
          <div className="expense-row">
            <span>{custom ? '合计 ' + formatAmount(splitCurrency, preview.sum)
              : splitMode === 'equal' ? form.participantIds.length + ' 人平分' : who(snap, form.splitUser) + '承担'}</span>
            {preview.fill && <button type="button" className="link expense-text-action" onClick={() => {
              if (preview.fill) setShare(preview.fill.id, preview.fill.value);
            }}>填入剩余</button>}
          </div>
          {preview.note && <p className="muted small">{preview.note}</p>}
          {preview.issue && (!preview.pristine || custom) && <p className={preview.pristine ? 'muted small' : 'field-error'}>{preview.issue}</p>}
        </div>
      </div>
      <div className="expense-meta">
        <label className="expense-row">
          <span className="expense-label">日期</span>
          <select value={form.day} onChange={(event) => patch({ day: Number(event.target.value) })}>
            {allDays(snap.trip).map((day) => <option key={day} value={day}>{dayFull(snap.trip, day)}</option>)}
          </select>
        </label>
        <label className="expense-row">
          <span className="expense-label">类别</span>
          <select value={form.category} onChange={(e) => patch({ category: e.target.value })}>
            {CATEGORIES.map((category) => <option key={category}>{category}</option>)}
          </select>
        </label>
        <label className="expense-row expense-name-row">
          <span className="expense-label">名称</span>
          <input value={form.name} onChange={(e) => patch({ name: e.target.value })}
            maxLength={LIMITS.expenseName} placeholder={`选填，默认用「${form.category}」`} />
        </label>
        {!expense ? (
          <div className="field ledger-image">
            <span>图片备注</span>
            <LedgerImagePicker file={imageDraft.file} label={imageDraft.file ? '重选图片' : '选择图片'}
              disabled={busy} onSelect={imageDraft.choose} />
          </div>
        ) : (
          <div className="expense-void">
            <p className="muted small">{who(snap, expense.createdBy)} 记于 {new Date(expense.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</p>
            <ConfirmButton label="作废这笔账" confirmLabel="确定作废" onConfirm={voidExpense} disabled={busy} />
          </div>
        )}
      </div>
      <div className="expense-footer expense-row">
        <span className="muted small">{preview.hasPaid ? '人民币实付' : '预计支出'}</span>
        <strong>{preview.totalFen ? (preview.hasPaid ? '' : '≈ ') + formatFen(preview.totalFen) : '—'}</strong>
      </div>
    </Sheet>
  );
}

function RepaymentSheet({ snap, initial, refresh, onClose }: { snap: TripSnapshot; initial: RepaymentForm; refresh: Refresh; onClose: () => void }) {
  const { suggestion, version } = initial;
  const me = snap.me.id;
  const others = snap.members.filter((m) => m.id !== me).map((m) => ({ value: m.id, label: m.name }));
  const [id] = useState(newId);
  const [direction, setDirection] = useState<'send' | 'receive'>(suggestion?.toId === me ? 'receive' : 'send');
  const [partner, setPartner] = useState(suggestion
    ? (suggestion.fromId === me ? suggestion.toId : suggestion.fromId) : others[0].value);
  const fromId = direction === 'send' ? me : partner;
  const toId = direction === 'send' ? partner : me;
  const [amount, setAmount] = useState(suggestion ? fenToInput(suggestion.amountFen) : '');
  const [amountError, setAmountError] = useState('');
  const [imageFailure, setImageFailure] = useState<LedgerImageFailure | null>(null);
  const [conflict, setConflict] = useState(false);
  const amountField = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const imageDraft = useNewLedgerImage(snap.trip.id, 'repayments');
  const { busy, error, setError, run } = useAction();
  // 网络超时后，同一笔可能已由实时通知回填。沿用原 ID 继续传图，不新增还款。
  const recorded = snap.repayments.some((r) => r.id === id);
  const expired = !recorded && !busy && (conflict || snap.version !== version);

  useEffect(() => {
    if (error) feedback.current?.focus();
  }, [error]);

  const save = async () => {
    if (busy || expired) return;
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
        if (!recorded) await roomApi(snap.trip.id).createRepayment(id, fromId, toId, fen, version);
      } catch (e) {
        if (e instanceof ApiFailure && e.code === 'conflict') {
          setConflict(true);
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
    <Sheet title="登记还款" className="journal-sheet repayment-sheet" onBack={() => { if (!busy) onClose(); }} backLabel="取消" action={
      <button type="button" className="link" disabled={busy || expired} onClick={save}>{busy ? '登记中…' : recorded ? '完成' : '确认登记'}</button>
    }>
      <p className="muted small repayment-intro">实际转账后再登记，双方只需记一次。</p>
      {recorded && !busy && <p role="status">这笔还款已登记。{imageDraft.file && '点「完成」继续保存图片备注。'}</p>}
      {expired ? <div className="form-error" role="alert">
        <p>账本已更新，请核对还款记录后再登记。</p>
        <button className="btn small" type="button" onClick={onClose}>返回账本</button>
      </div> : error && !recorded && <div className="form-error" role="alert" tabIndex={-1} ref={feedback}>
        <p>{error}</p>
      </div>}
      <fieldset disabled={busy || expired || recorded}>
        {suggestion ? <div className="settlement-route">
          <strong>{who(snap, fromId)} 付给 {who(snap, toId)}</strong>
          <span className="muted small">待结算 {formatFen(suggestion.amountFen)}，可按实际转账金额修改。</span>
        </div> : <>
          <div className="field">
            <span>转账方向</span>
            <Pills value={direction} options={[{ value: 'send', label: '我付款' }, { value: 'receive', label: '我收款' }]}
              label="转账方向" onChange={setDirection} />
          </div>
          <div className="field">
            <span>{direction === 'send' ? '收款人' : '付款人'}</span>
            <Pills value={partner} options={others} label="转账对方" onChange={setPartner} />
          </div>
        </>}

        <label className="field req">
          <span>金额（元）</span>
          <input ref={amountField} type="number" inputMode="decimal" value={amount} placeholder="0.00" aria-label="金额（元）"
            onChange={(e) => { setAmount(e.target.value); setAmountError(''); }} aria-invalid={!!amountError || undefined}
            aria-describedby={amountError ? 'repayment-amount-error' : undefined} />
          {amountError && <span id="repayment-amount-error" className="field-error" role="alert">{amountError}</span>}
        </label>

        <div className="field ledger-image">
          <span>图片备注</span>
          <LedgerImagePicker file={imageDraft.file} label={imageDraft.file ? '重选图片' : '选择图片'}
            disabled={busy || expired || recorded} onSelect={imageDraft.choose} />
        </div>
      </fieldset>
    </Sheet>
  );
}
