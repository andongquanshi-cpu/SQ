import { useEffect, useState, type FormEvent } from 'react';
import type { Account, RoomSummary } from '../shared/types.ts';
import { LIMITS } from '../shared/limits.ts';
import { api, ApiFailure, newId } from './api.ts';
import { Profile } from './Profile.tsx';
import { DiaryIcon, errorText, FrogIcon, Pills, Sheet, TripFrog, useAction } from './ui.tsx';
import './trips-index.css';

type Action = 'create' | 'join';
type Rooms = { kind: 'loading' } | { kind: 'ready'; items: RoomSummary[] } | { kind: 'error'; message: string };

export function MyTrips({ account, onOpen, onSignedOut }: {
  account: Account;
  onOpen: (roomId: string) => void;
  onSignedOut: () => void;
}) {
  const [rooms, setRooms] = useState<Rooms>({ kind: 'loading' });
  const [action, setAction] = useState<Action | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const reload = () => {
      if (document.visibilityState === 'visible') setAttempt(n => n + 1);
    };
    document.addEventListener('visibilitychange', reload);
    window.addEventListener('online', reload);
    return () => {
      document.removeEventListener('visibilitychange', reload);
      window.removeEventListener('online', reload);
    };
  }, []);

  useEffect(() => {
    const request = new AbortController();
    api.rooms(request.signal).then((items) => {
      if (!request.signal.aborted) setRooms({ kind: 'ready', items });
    }).catch((e: unknown) => {
      if (request.signal.aborted) return;
      if (e instanceof ApiFailure && e.status === 401) onSignedOut();
      else setRooms({ kind: 'error', message: errorText(e, '旅行加载失败') });
    });
    return () => request.abort();
  }, [attempt, onSignedOut]);

  const items = rooms.kind === 'ready' ? rooms.items : [];
  const active = items.filter((room) => !room.archivedAt);
  const archived = items.filter((room) => room.archivedAt);
  const owned = active.filter((room) => room.role === 'owner').length;
  const quotaReached = owned >= 3;

  return (
    <div className="app journal-surface trips-index">
      <header className="bar trips-index-bar">
        <div className="trips-title"><TripFrog /><h1>我的旅行</h1></div>
        <button type="button" className="link trips-account" onClick={() => setShowProfile(true)}>
          <span className="bar-btn journal-round-button" aria-hidden="true"><DiaryIcon name="person" /></span>
          我的账号
        </button>
      </header>
      <main className="trip-list">
        <div className="trip-list-actions">
          <button type="button" className="btn primary journal-ink-button trip-list-action" disabled={rooms.kind !== 'ready' || quotaReached}
            aria-describedby={quotaReached ? 'trip-quota-notice' : undefined} onClick={() => setAction('create')}>
            <DiaryIcon name="plus" />新建旅行
          </button>
          <button type="button" className="btn trip-list-action" onClick={() => setAction('join')}>
            <DiaryIcon name="envelope" />凭邀请码加入
          </button>
        </div>
        {quotaReached && <p className="notice small trip-quota-notice" id="trip-quota-notice" role="status">
          你创建的 3 趟旅行都在进行中。先归档一趟，就能新建或恢复。
        </p>}
        {rooms.kind === 'loading' && <p className="muted" role="status">加载中…</p>}
        {rooms.kind === 'error' && (
          <div>
            <p className="error" role="alert">{rooms.message}</p>
            <button type="button" className="btn" onClick={() => {
              setRooms({ kind: 'loading' });
              setAttempt((n) => n + 1);
            }}>重试</button>
          </div>
        )}
        {rooms.kind === 'ready' && (
          <>
            <TripGroup title="进行中" summary={`我创建的 ${owned}/3`} items={active} onOpen={onOpen}
              scene="map" empty="暂无进行中的旅行" />
            <TripGroup title="已归档" items={archived} onOpen={onOpen}
              scene="rest" empty="暂无归档旅行" />
          </>
        )}
      </main>
      {action && <RoomAction action={action} onClose={() => setAction(null)} onOpen={onOpen} onSignedOut={onSignedOut} />}
      {showProfile && <Profile account={account} onClose={() => setShowProfile(false)} onSignedOut={onSignedOut} />}
    </div>
  );
}

function TripGroup({ title, summary, items, onOpen, empty, scene }: {
  title: string;
  summary?: string;
  items: RoomSummary[];
  onOpen: (roomId: string) => void;
  empty: string;
  scene: 'map' | 'rest';
}) {
  return (
    <section className="trip-group">
      <h2 className="trip-list-heading">
        <span className="trip-group-tab">{title}</span>
        {summary && <span className="muted small">{summary}</span>}
      </h2>
      {items.length === 0 && (
        <p className="trip-group-empty">
          <FrogIcon scene={scene} size={48} />
          <span>{empty}</span>
        </p>
      )}
      <div className="trip-cards">
        {items.map((room) => (
          <button type="button" key={room.id} className="trip-card" onClick={() => onOpen(room.id)}>
            <span className="trip-card-name">
              <strong>{room.name}</strong>
              <span className="trip-card-details muted small">
                {room.destination && <span>{room.destination}</span>}
                <span className="trip-card-seats">{room.role === 'owner' ? '房主' : '成员'} · {room.memberCount}/{room.capacity} 人</span>
              </span>
            </span>
            <DiaryIcon name="arrow" size={17} />
          </button>
        ))}
      </div>
    </section>
  );
}

const CAPACITIES = [1, 2, 3, 4].map((value) => ({ value, label: `${value} 人` }));

function RoomAction({ action, onOpen, onClose, onSignedOut }: {
  action: Action;
  onOpen: (roomId: string) => void;
  onClose: () => void;
  onSignedOut: () => void;
}) {
  const [id] = useState(newId);
  const [text, setText] = useState('');
  const [capacity, setCapacity] = useState(2);
  const { busy, error, setError, run } = useAction();
  const creating = action === 'create';
  const title = creating ? '新建旅行' : '加入旅行';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    void run(async () => {
      try {
        const room = creating ? await api.createRoom(id, value, capacity) : await api.joinRoom(value);
        onOpen(room.id);
      } catch (e) {
        if (e instanceof ApiFailure && e.status === 401) onSignedOut();
        throw e;
      }
    });
  };

  return (
    <Sheet className="journal-sheet" title={title} onBack={() => { if (!busy) onClose(); }} backLabel="取消">
      <form className="trip-room-form" onSubmit={submit}>
        <label className="field req">
          <span>{creating ? '旅行名称' : '房间邀请码'}</span>
          <input value={text} onChange={(e) => { setText(e.target.value); setError(''); }} disabled={busy}
            maxLength={creating ? LIMITS.roomName : undefined} inputMode={creating ? undefined : 'numeric'} required />
        </label>
        {!creating && <p className="muted small">邀请码由房主提供。</p>}
        {creating && (
          <fieldset className="field trip-capacity" disabled={busy}>
            <legend>旅行人数</legend>
            <Pills value={capacity} options={CAPACITIES} onChange={setCapacity} label="选择旅行人数" />
            <p className="muted small">{capacity === 1 ? '单人旅行，创建后不能加人。' : '含房主，创建后固定。'}</p>
          </fieldset>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="btn primary journal-ink-button" disabled={busy || !text.trim()}>{busy ? '请稍候…' : creating ? '创建' : '加入'}</button>
      </form>
    </Sheet>
  );
}
