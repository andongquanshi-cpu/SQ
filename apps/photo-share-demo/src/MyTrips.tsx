import { useEffect, useState, type FormEvent } from 'react';
import type { Account, RoomSummary } from '../shared/types.ts';
import { LIMITS } from '../shared/limits.ts';
import { api, ApiFailure, newId } from './api.ts';
import { Profile } from './Profile.tsx';
import { DiaryIcon, errorText, FrogIcon, Pills, Sheet, useAction } from './ui.tsx';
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
    const request = new AbortController();
    api.rooms(request.signal).then((items) => {
      if (!request.signal.aborted) setRooms({ kind: 'ready', items });
    }).catch((e: unknown) => {
      if (request.signal.aborted) return;
      if (e instanceof ApiFailure && e.status === 401) onSignedOut();
      else setRooms({ kind: 'error', message: errorText(e, '旅行本加载失败') });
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
        <h1><FrogIcon scene="depart" size={40} />我的旅行本</h1>
        <button type="button" className="link trips-account" onClick={() => setShowProfile(true)}>
          <span className="bar-btn journal-round-button" aria-hidden="true"><DiaryIcon name="person" /></span>
          我的账号
        </button>
      </header>
      <main className="trip-list">
        <div className="trip-list-actions">
          <button type="button" className="btn primary trip-list-action" disabled={rooms.kind !== 'ready' || quotaReached}
            aria-describedby={quotaReached ? 'trip-quota-notice' : undefined} onClick={() => setAction('create')}>
            <DiaryIcon name="plus" />新建旅行本
          </button>
          <button type="button" className="btn trip-list-action" onClick={() => setAction('join')}>
            <DiaryIcon name="envelope" />凭邀请码加入
          </button>
        </div>
        {quotaReached && <p className="notice small trip-quota-notice" id="trip-quota-notice" role="status">
          你已有 3 本进行中的自建旅行本。归档一本后即可新建或恢复。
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
            <TripGroup title="进行中" summary={`我创建的 ${owned}/3`} items={active} onOpen={onOpen} empty="还没有进行中的旅行本" scene="map" />
            <TripGroup title="已归档" items={archived} onOpen={onOpen} empty="归档的旅行本会显示在这里" scene="rest" />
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
      {items.length === 0 && <p className="trip-group-empty muted"><FrogIcon scene={scene} size={34} />{empty}</p>}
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
  const { busy, error, run } = useAction();
  const creating = action === 'create';
  const title = creating ? '新建旅行本' : '加入旅行本';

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
          <span>{creating ? '旅行本名称' : '房间邀请码'}</span>
          <input value={text} onChange={(e) => setText(e.target.value)} disabled={busy}
            maxLength={creating ? LIMITS.roomName : undefined} inputMode={creating ? undefined : 'numeric'} required />
        </label>
        {creating && (
          <fieldset className="field trip-capacity" disabled={busy}>
            <legend>旅行人数</legend>
            <Pills value={capacity} options={CAPACITIES} onChange={setCapacity} label="选择旅行人数" />
            <p className="muted small">含房主，创建后固定。</p>
          </fieldset>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy || !text.trim()}>{busy ? '请稍候…' : creating ? '创建' : '加入'}</button>
      </form>
    </Sheet>
  );
}
