// 账本页：总览、账目列表、还款记录
import { useState } from 'react';
import { CATEGORIES, computeShares, type ShareResult } from '../shared/money.ts';
import { allDays, dayFull, who, partner } from './trip.ts';
import { Empty, Sheet, Pills, ConfirmButton, useAction, errorText, conflictOf, Avatar, Frog } from './ui.tsx';
import { api, newId } from './api.ts';
import type { Currency, Expense, ExpenseInput, Member, SplitMode, TripSnapshot } from '../shared/types.ts';

const CURRENCY_OPTS = [
  { value: 'CNY' as const, label: '¥ 人民币' },
  { value: 'JPY' as const, label: '¥ 日元' },
];

export function Money({ snap, addingDay, onAdded }: { snap: TripSnapshot; addingDay: number | null; onAdded: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [repaying, setRepaying] = useState(false);

  // 从首页"记一笔"进来时自动打开新建表单
  if (addingDay !== null) {
    setCreating(true);
    onAdded();
  }

  const expenses = [...snap.expenses].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const open = editing ? snap.expenses.find((e) => e.id === editing) ?? null : null;
  const other = partner(snap);

  // 按天分组
  const byDay = new Map<number, Expense[]>();
  for (const e of expenses) {
    byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);
  }
  const days = [...byDay.keys()].sort((a, b) => b - a);

  const myBalance = snap.ledger.balances[snap.me.id] ?? 0;
  const otherBalance = other ? (snap.ledger.balances[other.id] ?? 0) : 0;

  return (
    <div className="page">
      <div className="ledger-summary">
        <div className="summary-row">
          <span className="muted">总支出</span>
          <span className="amount-main">¥{(snap.ledger.totalFen / 100).toFixed(2)}</span>
        </div>
        {other && (
          <div className="balance-row">
            <Avatar name={snap.me.name} me />
            <div className="balance-center">
              {myBalance === 0 && otherBalance === 0 && <span className="muted small">已结清</span>}
              {myBalance > 0 && <span className="balance-owe">{other.name} 欠我 ¥{(myBalance / 100).toFixed(2)}</span>}
              {myBalance < 0 && <span className="balance-owe">我欠 {other.name} ¥{(-myBalance / 100).toFixed(2)}</span>}
            </div>
            <Avatar name={other.name} />
          </div>
        )}
        {other && Math.abs(myBalance) > 0 && (
          <button className="btn small" style={{ marginTop: 8 }} onClick={() => setRepaying(true)}>记还款</button>
        )}
      </div>

      {expenses.length === 0 && <Empty title="还没有账目" hint="点右下角加号记一笔" mood="sleepy" />}

      {days.map((day) => (
        <section key={day} className="expense-day">
          <h3 className="day-header">{dayFull(snap.trip, day)}</h3>
          {byDay.get(day)!.map((e) => (
            <button key={e.id} className="expense-card" onClick={() => setEditing(e.id)}>
              <div className="expense-main">
                <span className="expense-name">{e.name}</span>
                <span className="muted small">{e.category} · {who(snap, e.payerId)} 付款</span>
              </div>
              <span className="expense-amount">¥{(e.cnyFen / 100).toFixed(2)}</span>
            </button>
          ))}
        </section>
      ))}

      {snap.repayments.length > 0 && (
        <section className="repayment-section">
          <h3 className="section-title">还款记录</h3>
          {snap.repayments.map((r) => (
            <div key={r.id} className="repayment-item">
              <span className="small">{who(snap, r.fromId)} → {who(snap, r.toId)}</span>
              <span className="small">¥{(r.amountFen / 100).toFixed(2)}</span>
            </div>
          ))}
        </section>
      )}

      <button className="fab" onClick={() => setCreating(true)} aria-label="记一笔">+</button>

      {open && <ExpenseEdit snap={snap} expense={open} onClose={() => setEditing(null)} />}
      {creating && <ExpenseEdit snap={snap} expense={null} initDay={addingDay ?? undefined} onClose={() => setCreating(false)} />}
      {repaying && other && <RepaymentSheet snap={snap} other={other} onClose={() => setRepaying(false)} />}
    </div>
  );
}

function ExpenseEdit({ snap, expense, initDay, onClose }: { snap: TripSnapshot; expense: Expense | null; initDay?: number; onClose: () => void }) {
  const isNew = !expense;
  const [day, setDay] = useState(expense?.day ?? initDay ?? 0);
  const [name, setName] = useState(expense?.name ?? '');
  const [category, setCategory] = useState(expense?.category ?? CATEGORIES[0]);
  const [currency, setCurrency] = useState<Currency>(expense?.currency ?? 'JPY');
  const [amount, setAmount] = useState(expense ? String(expense.amount / (expense.currency === 'CNY' ? 100 : 1)) : '');
  const [payerId, setPayerId] = useState(expense?.payerId ?? snap.me.id);
  const [splitMode, setSplitMode] = useState<SplitMode>(expense?.splitMode ?? 'equal');
  const [splitUser, setSplitUser] = useState(expense?.splitMode === 'one' ? Object.keys(expense.shares)[0] : snap.me.id);
  const [customShares, setCustomShares] = useState<Record<string, string>>(
    expense?.splitMode === 'custom' ? Object.fromEntries(snap.members.map((m) => [m.id, String((expense.shares[m.id] ?? 0) / 100)])) : {}
  );
  const { busy, error, setError, run } = useAction();

  const rate = snap.trip.jpyRate;
  const amountNum = parseFloat(amount);
  const amountRaw = currency === 'CNY' ? Math.round(amountNum * 100) : Math.round(amountNum);
  const cnyFen = currency === 'CNY' ? amountRaw : Math.round(amountRaw * rate * 100);

  const save = async () => {
    if (!name.trim()) {
      setError('名称不能为空');
      return;
    }
    if (!amountNum || amountNum <= 0) {
      setError('金额要大于 0');
      return;
    }

    let split: ExpenseInput['split'];
    if (splitMode === 'equal') {
      split = { mode: 'equal' };
    } else if (splitMode === 'one') {
      split = { mode: 'one', userId: splitUser };
    } else {
      const shares: Record<string, number> = {};
      for (const m of snap.members) {
        const v = parseFloat(customShares[m.id] ?? '0');
        shares[m.id] = Math.round(v * 100);
      }
      split = { mode: 'custom', shares };
    }

    const ok = await run(async () => {
      const input: ExpenseInput = { day, name: name.trim(), category, currency, amount: amountRaw, rate: currency === 'CNY' ? 1 : rate, payerId, split };
      if (isNew) {
        await api.createExpense(newId(), input);
      } else {
        await api.updateExpense(expense.id, input, expense.version).catch((e) => {
          const cur = conflictOf<Expense>(e);
          if (cur) {
            setDay(cur.day);
            setName(cur.name);
            setCategory(cur.category);
            setCurrency(cur.currency);
            setAmount(String(cur.amount / (cur.currency === 'CNY' ? 100 : 1)));
            setPayerId(cur.payerId);
            setSplitMode(cur.splitMode);
          }
          throw e;
        });
      }
    });
    if (ok) onClose();
  };

  const voidExpense = async () => {
    const ok = await run(async () => { await api.voidExpense(expense!.id); });
    if (ok) onClose();
  };

  return (
    <Sheet title={isNew ? '记一笔' : '编辑账目'} onBack={onClose} backLabel="取消" action={
      <button className="link" disabled={busy} onClick={save}>{isNew ? '保存' : '保存'}</button>
    }>
      <label className="field">
        <span>日期</span>
        <Pills value={day} options={allDays(snap.trip).map((d) => ({ value: d, label: d === 0 ? '出发前' : `第 ${d} 天` }))} onChange={setDay} label="选择日期" />
      </label>

      <label className="field req">
        <span>名称</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="吃了什么、买了什么" maxLength={40} />
      </label>

      <label className="field">
        <span>类别</span>
        <Pills value={category} options={CATEGORIES.map((c) => ({ value: c, label: c }))} onChange={setCategory} label="类别" />
      </label>

      <label className="field req">
        <span>币种</span>
        <Pills value={currency} options={CURRENCY_OPTS} onChange={setCurrency} label="币种" />
      </label>

      <label className="field req">
        <span>金额</span>
        <input type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
        {currency === 'JPY' && amountNum > 0 && <span className="muted small">≈ ¥{(cnyFen / 100).toFixed(2)} 人民币（汇率 {rate}）</span>}
      </label>

      <label className="field">
        <span>谁付的</span>
        <Pills value={payerId} options={snap.members.map((m) => ({ value: m.id, label: who(snap, m.id) }))} onChange={setPayerId} label="付款人" />
      </label>

      <label className="field">
        <span>怎么分</span>
        <Pills value={splitMode} options={[
          { value: 'equal', label: '平分' },
          { value: 'one', label: '一人承担' },
          { value: 'custom', label: '自定义' },
        ]} onChange={setSplitMode} label="分摊方式" />
      </label>

      {splitMode === 'one' && (
        <Pills value={splitUser} options={snap.members.map((m) => ({ value: m.id, label: who(snap, m.id) }))} onChange={setSplitUser} label="承担人" />
      )}

      {splitMode === 'custom' && (
        <div className="custom-split">
          {snap.members.map((m) => (
            <label key={m.id} className="split-row">
              <span>{who(snap, m.id)} 承担（元）</span>
              <input type="number" inputMode="decimal" value={customShares[m.id] ?? ''} onChange={(e) => setCustomShares({ ...customShares, [m.id]: e.target.value })} />
            </label>
          ))}
        </div>
      )}

      {error && <p className="error">{error}</p>}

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

function RepaymentSheet({ snap, other, onClose }: { snap: TripSnapshot; other: Member; onClose: () => void }) {
  const myBalance = snap.ledger.balances[snap.me.id] ?? 0;
  const [amount, setAmount] = useState('');
  const { busy, error, setError, run } = useAction();

  const save = async () => {
    const fen = Math.round(parseFloat(amount) * 100);
    if (!fen || fen <= 0) {
      setError('金额要大于 0');
      return;
    }
    const ok = await run(async () => {
      const fromId = myBalance < 0 ? snap.me.id : other.id;
      const toId = myBalance < 0 ? other.id : snap.me.id;
      await api.createRepayment(newId(), fromId, toId, fen);
    });
    if (ok) onClose();
  };

  return (
    <Sheet title="记还款" onBack={onClose} backLabel="取消" action={
      <button className="link" disabled={busy} onClick={save}>保存</button>
    }>
      <div className="repay-info">
        <Frog mood="happy" size={80} />
        <p style={{ marginTop: 16 }}>
          {myBalance < 0 ? `我还给 ${other.name}` : `${other.name} 还给我`}
        </p>
      </div>

      <label className="field req" style={{ marginTop: 24 }}>
        <span>金额（元）</span>
        <input type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
      </label>

      {error && <p className="error">{error}</p>}
    </Sheet>
  );
}
