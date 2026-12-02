import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { newId, photoUrl } from './api.ts';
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
import { DiaryIcon, FrogIcon } from './ui.tsx';
import type { TripSnapshot } from '../shared/types.ts';
import './journal.css';

type Tab = 'home' | 'plans' | 'album' | 'money';
const TABS = [
  { id: 'home', title: '首页', icon: 'idle' },
  { id: 'plans', title: '行程', icon: 'map' },
  { id: 'album', title: '相册', icon: 'camera' },
  { id: 'money', title: '账本', icon: 'receipt' },
] as const;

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

export function Album({ initial, onBack, onSignedOut }: { initial: TripSnapshot; onBack: () => void; onSignedOut: () => void }) {
  const { snap, sync, refresh } = useTrip(initial, onSignedOut);
  const archived = Boolean(snap.trip.archivedAt);
  const [tab, setTab] = useState<Tab>('home');
  const [selectedPlanDay, setSelectedPlanDay] = useState<number | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [showRoom, setShowRoom] = useState(false);
  // 首页快捷操作在对应标签打开新建表单。
  const [quickAdd, setQuickAdd] = useState<'plan' | 'expense' | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const previewUrls = useRef(new Set<string>());

  useEffect(() => {
    const controller = new AbortController();
    const previews = previewUrls.current;
    lifetime.current = controller;
    return () => {
      controller.abort();
      lifetime.current = null;
      previews.forEach((url) => URL.revokeObjectURL(url));
      previews.clear();
    };
  }, []);

  const releasePreview = (url: string) => {
    previewUrls.current.delete(url);
    URL.revokeObjectURL(url);
  };

  const goTab = (next: Tab, add: typeof quickAdd = null) => {
    setQuickAdd(add);
    setTab(next);
  };

  const patch = (id: string, p: Partial<Pending>) =>
    setPending((list) => list.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const run = async (item: Pending) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    try {
      let prepared = item.prepared;
      if (!prepared) {
        patch(item.id, { status: 'preparing', error: undefined });
        // 从 EXIF 读拍摄时间；读不到就用文件修改时间。
        const exif = await readTakenAt(item.file);
        const takenAt = exif ?? localStamp(new Date(item.file.lastModified));
        prepared = await prepareImage(item.file, takenAt);
        if (signal.aborted) {
          URL.revokeObjectURL(prepared.previewUrl);
          return;
        }
        previewUrls.current.add(prepared.previewUrl);
        patch(item.id, { prepared });
      }
      patch(item.id, { status: 'uploading', progress: 0, error: undefined });
      // 重试沿用同一个 id，服务器据此去重
      await uploadPhoto(snap.trip.id, item.id, prepared.blob, prepared.width, prepared.height, prepared.takenAt,
        (r) => patch(item.id, { progress: r }), signal);
      await refresh();
      if (signal.aborted) return;
      setPending((list) => list.filter((x) => x.id !== item.id));
      releasePreview(prepared.previewUrl);
    } catch (e) {
      if (!signal.aborted) patch(item.id, { status: 'failed', error: e instanceof Error ? e.message : '上传失败' });
    }
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (archived) return;
    const items: Pending[] = files.map((file) => ({ id: newId(), name: file.name, status: 'preparing', progress: 0, file }));
    setPending((list) => [...items, ...list]);
    // 一张一张传，手机网络下比并发更稳
    void items.reduce((p, item) => p.then(() => run(item)), Promise.resolve());
  };

  const nameOf = (id: string) => snap.members.find((m) => m.id === id)?.name ?? '已退出成员';
  const open = snap.photos.find((p) => p.id === openId);
  const groups = groupPhotos(snap.trip, snap.photos);
  const backToTrips = () => {
    if (pending.length === 0 || confirm('有照片还未确认上传完成。要返回旅行本列表吗？')) onBack();
  };

  return (
    <div className="app journal-surface travel-book">
      <div className="trip-navigation">
        <header className="room-masthead">
          <div className="room-toolbar">
            <button type="button" className="link room-back" onClick={backToTrips}>‹ 旅行本</button>
            <span className={`sync ${sync}`} role="status">{SYNC_LABEL[sync]}</span>
            <div className="room-tools">
              <button type="button" className="bar-btn journal-round-button" onClick={() => setShowProfile(true)} aria-label="我的账号"><DiaryIcon name="person" /></button>
              <button type="button" className="bar-btn journal-round-button" onClick={() => setShowRoom(true)} aria-label="房间信息"><DiaryIcon name="settings" /></button>
            </div>
          </div>
          <div className="room-caption">
            <span className="room-title">{snap.trip.name}</span>
            {snap.trip.destination && <span className="room-location">
              <DiaryIcon name="pin" size={14} /><span className="room-destination">{snap.trip.destination}</span>
            </span>}
          </div>
        </header>

        <nav className="tabs" aria-label="旅行本功能">
          {TABS.map(({ id, title, icon }) => (
            <button type="button" key={id} className={tab === id ? 'active' : ''}
              aria-current={tab === id ? 'page' : undefined} onClick={() => goTab(id)}>
              <FrogIcon scene={icon} /><span className="tab-label">{title}</span>
            </button>
          ))}
        </nav>
      </div>
      {archived && <p className="notice trip-archive-notice">这个旅行本已归档，可以回看。</p>}

      {tab === 'home' && (
        <Home snap={snap} onAddPlan={() => goTab('plans', 'plan')} onAddExpense={() => goTab('money', 'expense')}
          onInvite={() => setShowRoom(true)} />
      )}

      {tab === 'plans' && <Plans key={`plans:${archived}`} snap={snap} refresh={refresh} startAdding={!archived && quickAdd === 'plan'}
        selectedDay={selectedPlanDay} onDayChange={setSelectedPlanDay} />}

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
                      {!archived && <button className="btn small" onClick={() => run(p)}>重试</button>}
                      <button className="link small" onClick={() => {
                        if (p.prepared) releasePreview(p.prepared.previewUrl);
                        setPending((l) => l.filter((x) => x.id !== p.id));
                      }}>放弃</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {snap.photos.length === 0 && pending.length === 0 && (
            <div className="center muted">
              <FrogIcon scene="camera" size={46} />
              <p>{archived ? '还没有照片。' : '还没有照片，点下方按钮上传第一张。'}</p>
            </div>
          )}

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
                      <img src={photoUrl(snap.trip.id, p.id)} alt={p.location || '照片'} loading="lazy" />
                      {(notes > 0 || p.location) && <span className="badge">{p.location ? '📍' : ''}{notes > 0 ? `💬${notes}` : ''}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}

          {!archived && (
            <>
              <button type="button" className="fab" onClick={() => fileInput.current?.click()}><DiaryIcon name="plus" />上传照片</button>
              <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={onPick} />
            </>
          )}
          {open && <PhotoDetail key={`${open.id}:${archived}`} photo={open} snap={snap} nameOf={nameOf} refresh={refresh}
            onClose={() => setOpenId(null)} />}
        </>
      )}

      {tab === 'money' && <Money key={`money:${archived}`} snap={snap} refresh={refresh} startAdding={!archived && quickAdd === 'expense'} />}
      {showProfile && <Profile account={snap.me} onClose={() => setShowProfile(false)} onSignedOut={onSignedOut} />}
      {showRoom && <RoomSettings key={`settings:${archived}`} snap={snap} refresh={refresh} onClose={() => setShowRoom(false)} />}
    </div>
  );
}
