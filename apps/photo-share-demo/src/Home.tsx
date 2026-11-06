// 首页：两个快捷按钮"写计划"和"记一笔"
import { Frog } from './ui.tsx';
import { defaultPlanDay, defaultExpenseDay } from './trip.ts';
import type { TripSnapshot } from '../shared/types.ts';

export function Home({ snap, onAddPlan, onAddExpense }: {
  snap: TripSnapshot;
  onAddPlan: (day: number) => void;
  onAddExpense: (day: number) => void;
}) {
  return (
    <div className="page home">
      <div className="home-frog">
        <Frog mood="cheer" size={120} />
      </div>
      <h2 className="home-title">{snap.trip.name}</h2>
      <p className="muted">{snap.trip.destination || '准备出发'}</p>

      <div className="home-actions">
        <button className="home-btn" onClick={() => onAddPlan(defaultPlanDay(snap.trip))}>
          <span className="home-btn-icon">📝</span>
          <span className="home-btn-label">写计划</span>
        </button>
        <button className="home-btn" onClick={() => onAddExpense(defaultExpenseDay(snap.trip))}>
          <span className="home-btn-icon">💰</span>
          <span className="home-btn-label">记一笔</span>
        </button>
      </div>

      <div className="home-stats">
        <div className="stat-item">
          <span className="stat-num">{snap.plans.filter((p) => p.status !== 'cancel').length}</span>
          <span className="stat-label">行程</span>
        </div>
        <div className="stat-item">
          <span className="stat-num">{snap.photos.length}</span>
          <span className="stat-label">照片</span>
        </div>
        <div className="stat-item">
          <span className="stat-num">{snap.expenses.length}</span>
          <span className="stat-label">账目</span>
        </div>
      </div>
    </div>
  );
}
