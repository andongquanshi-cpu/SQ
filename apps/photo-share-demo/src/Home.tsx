// 首页：旅行概览和常用操作。
import { FrogIcon } from './ui.tsx';
import type { TripSnapshot } from '../shared/types.ts';

export function Home({ snap, onAddPlan, onAddExpense, onInvite }: {
  snap: TripSnapshot;
  onAddPlan: () => void;
  onAddExpense: () => void;
  onInvite: () => void;
}) {
  const { trip } = snap;
  const archived = Boolean(trip.archivedAt);

  return (
    <main className="page home">
      <div className="home-cover">
        <h2 className="home-title">
          <FrogIcon scene={archived ? 'rest' : 'depart'} size={44} />
          <span>{trip.name}</span>
        </h2>
        <p className="muted">{trip.destination || '准备出发'}</p>
      </div>

      {!archived && (
        <div className="home-actions">
          <button type="button" className="home-btn" onClick={onAddPlan}>
            <FrogIcon scene="map" />写计划
          </button>
          <button type="button" className="home-btn" onClick={onAddExpense}>
            <FrogIcon scene="receipt" />记一笔
          </button>
        </div>
      )}
      {!archived && trip.ownerId === snap.me.id && trip.inviteCode && (
        <button type="button" className="btn home-invite" onClick={onInvite}>邀请同行</button>
      )}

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
    </main>
  );
}
