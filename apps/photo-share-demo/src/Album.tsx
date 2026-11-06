import { useRef, useState, type ChangeEvent } from 'react';
import { api, newId } from './api.ts';
import { prepareImage } from './image.ts';
import { uploadPhoto } from './upload.ts';
import { readTakenAt } from './exif.ts';
import { localStamp } from '../shared/days.ts';
import { groupPhotos } from './trip.ts';
import { useTrip, type SyncState } from './useTrip.ts';
import { PhotoDetail } from './PhotoDetail.tsx';
import { Plans } from './Plans.tsx';
import { Money } from './Money.tsx';
import { Home } from './Home.tsx';
import { Profile } from './Profile.tsx';
import { RoomSettings } from './RoomSettings.tsx';
import type { TripSnapshot } from '../shared/types.ts';

type Tab = 'home' | 'plans' | 'album' | 'money';

/** 本机上传队列里的一项。只有服务器确认后才会从这里移走、出现在共同相册。 */
interface Pending {
  id: string;
  name: string;
  status: 'preparing' | 'uploading' | 'failed';
  progress: number;
  error?: string;
  prepared?: { blob: Blob; width: number; height: number; previewUrl: string; takenAt: string | null };
  file: File;
}

const SYNC_LABEL: Record<SyncState, string> = { live: '已连接', reconnecting: '重连中…', offline: '离线' };

export function Album({ initial, onSignedOut }: { initial: TripSnapshot; onSignedOut: () => void }) {
  const { snap, sync, refresh } = useTrip(initial, onSignedOut);
  const [tab, setTab] = useState<Tab>('home');
  const [pending, setPending] = useState<Pending[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [showRoom, setShowRoom] = useState(false);
  const [addingPlan, setAddingPlan] = useState<number | null>(null);
  const [addingExpense, setAddingExpense] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const patch = (id: string, p: Partial<Pending>) =>
    setPending((list) => list.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const run = async (item: Pending) => {
    try {
      let prepared = item.prepared;
      if (!prepared) {
        patch(item.id, { status: 'preparing', error: undefined });
        // 从 EXIF 读拍摄时间；读不到就用文件修改时间。
        const exif = await readTakenAt(item.file);
        const takenAt = exif ?? localStamp(new Date(item.file.lastModified));
        prepared = await prepareImage(item.file, takenAt);
        patch(item.id, { prepared });
      }
      patch(item.id, { status: 'uploading', progress: 0, error: undefined });
      // 重试沿用同一个 id，服务器据此去重
      await uploadPhoto(item.id, prepared.blob, prepared.width, prepared.height, prepared.takenAt, (r) => patch(item.id, { progress: r }));
      await refresh();
      setPending((list) => list.filter((x) => x.id !== item.id));
      URL.revokeObjectURL(prepared.previewUrl);
    } catch (e) {
      patch(item.id, { status: 'failed', error: e instanceof Error ? e.message : '上传失败' });
    }
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    const items: Pending[] = files.map((file) => ({ id: newId(), name: file.name, status: 'preparing', progress: 0, file }));
    setPending((list) => [...items, ...list]);
    // 一张一张传，手机网络下比并发更稳
    void items.reduce((p, item) => p.then(() => run(item)), Promise.resolve());
  };

  const nameOf = (id: string) => snap.members.find((m) => m.id === id)?.name ?? '已退出成员';
  const photos = [...snap.photos].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const open = photos.find((p) => p.id === openId);
  const groups = groupPhotos(snap.trip, snap.photos);

  return (
    <div className="app">
      <header className="bar">
        <button className="bar-btn" onClick={() => setShowProfile(true)} aria-label="我的">👤</button>
        <div className="bar-center">
          <div className="room-name">{snap.trip.name}{snap.trip.destination && <small>{snap.trip.destination}</small>}</div>
        </div>
        <button className="bar-btn" onClick={() => setShowRoom(true)} aria-label="房间信息">⚙️</button>
      </header>

      <div className="tabs">
        <button className={tab === 'home' ? 'active' : ''} onClick={() => setTab('home')}>首页</button>
        <button className={tab === 'plans' ? 'active' : ''} onClick={() => setTab('plans')}>行程</button>
        <button className={tab === 'album' ? 'active' : ''} onClick={() => setTab('album')}>相册</button>
        <button className={tab === 'money' ? 'active' : ''} onClick={() => setTab('money')}>账本</button>
      </div>

      {tab === 'home' && (
        <Home snap={snap} onAddPlan={(day) => { setAddingPlan(day); setTab('plans'); }} onAddExpense={(day) => { setAddingExpense(day); setTab('money'); }} />
      )}

      {tab === 'plans' && <Plans snap={snap} addingDay={addingPlan} onAdded={() => setAddingPlan(null)} />}

      {tab === 'album' && (
        <>
          {pending.length > 0 && (
            <ul className="pending">
              {pending.map((p) => (
                <li key={p.id}>
                  {p.prepared ? <img src={p.prepared.previewUrl} alt="" /> : <div className="ph" />}
                  <div className="pending-info">
                    <span className="small">{p.name}</span>
                    {p.status === 'preparing' && <span className="muted small">处理中…</span>}
                    {p.status === 'uploading' && <progress value={p.progress} max={1} />}
                    {p.status === 'failed' && <span className="error small">{p.error}（未共享）</span>}
                  </div>
                  {p.status === 'failed' && (
                    <div className="pending-actions">
                      <button className="btn small" onClick={() => run(p)}>重试</button>
                      <button className="link small" onClick={() => setPending((l) => l.filter((x) => x.id !== p.id))}>放弃</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {photos.length === 0 && pending.length === 0 && <p className="center muted">还没有照片，点下方按钮上传第一张。</p>}

          {groups.map((g) => (
            <section key={g.key} className="photo-group">
              <h2 className="group-title">
                {g.title}
                <span className="group-sub">{g.sub}</span>
              </h2>
              <div className="grid">
                {g.photos.map((p) => {
                  const notes = snap.notes.filter((n) => n.photoId === p.id).length;
                  return (
                    <button key={p.id} className="tile" onClick={() => setOpenId(p.id)}>
                      <img src={`/api/photos/${p.id}`} alt={p.location || '照片'} loading="lazy" />
                      {(notes > 0 || p.location) && <span className="badge">{p.location ? '📍' : ''}{notes > 0 ? `💬${notes}` : ''}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}

          <button className="fab" onClick={() => fileInput.current?.click()}>＋ 上传照片</button>
          <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={onPick} />

          {open && <PhotoDetail photo={open} snap={snap} nameOf={nameOf} refresh={refresh} onClose={() => setOpenId(null)} />}
        </>
      )}

      {tab === 'money' && <Money snap={snap} addingDay={addingExpense} onAdded={() => setAddingExpense(null)} />}

      {showProfile && <Profile snap={snap} onClose={() => setShowProfile(false)} onSignedOut={onSignedOut} />}
      {showRoom && <RoomSettings snap={snap} onClose={() => setShowRoom(false)} />}
    </div>
  );
}
