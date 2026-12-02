// 首页：旅行概览和常用操作。
import { DiaryIcon, FrogIcon } from './ui.tsx';
import postmark from './assets/airmail-postmark.png';
import type { TripSnapshot } from '../shared/types.ts';

function PaperAction({ kind, onClick }: { kind: 'plan' | 'expense'; onClick: () => void }) {
  const plan = kind === 'plan';
  return (
    <button type="button" className="home-btn paper-action" onClick={onClick}>
      <svg className="paper-edge" viewBox="0 0 160 88" preserveAspectRatio="none" aria-hidden="true">
        {plan ? <>
          <path className="paper-underleaf" d="M5 79 6 85 Q59 86 111 84 L152 85 154 57" />
          <path className="paper-face" d="M3 5 Q58 3 139 4 L156 20 155 81 Q101 80 62 82 L3 81 Q4 42 3 5Z" />
          <path d="M139 5 138 20 Q145 18 155 20" />
        </> : <>
          <path className="paper-face" d="M3 5 Q78 3 157 5 L156 83 149 79 141 84 133 79 125 84 117 80 109 84 101 79 93 84 85 80 77 84 69 79 61 84 53 79 45 84 37 80 29 84 21 79 13 84 4 80Z" />
          <path className="paper-perforation" d="M8 73 Q76 72 152 74" />
        </>}
      </svg>
      <FrogIcon scene={plan ? 'map' : 'receipt'} />
      <span className="paper-label">{plan ? '写计划' : '记一笔'}</span>
      <span className="paper-arrow"><DiaryIcon name="arrow" size={18} /></span>
    </button>
  );
}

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
        <div className="home-heading">
          <FrogIcon scene={archived ? 'rest' : 'depart'} size={44} />
          <h2 className="home-title">{trip.name}</h2>
          <p className="muted">{trip.destination || '准备出发'}</p>
        </div>
        <img className="home-postmark" src={postmark} alt="" />
      </div>

      {!archived && (
        <div className="home-actions">
          <PaperAction kind="plan" onClick={onAddPlan} />
          <PaperAction kind="expense" onClick={onAddExpense} />
        </div>
      )}
      {!archived && trip.ownerId === snap.me.id && trip.inviteCode && (
        <button type="button" className="link home-invite" onClick={onInvite}>
          <span className="invite-bubble"><DiaryIcon name="envelope" size={16} />邀请同行</span>
        </button>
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
