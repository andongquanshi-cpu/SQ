import { useState, type FormEvent } from 'react';
import { roomApi, photoUrl, thumbnailUrl, ApiFailure, newId } from './api.ts';
import { LIMITS } from '../shared/limits.ts';
import type { Note, Photo, TripSnapshot } from '../shared/types.ts';

interface Props {
  photo: Photo;
  snap: TripSnapshot;
  nameOf: (id: string) => string;
  refresh: () => Promise<void>;
  onNoteSaved: (note: Note) => void;
  onClose: () => void;
}

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function PhotoDetail({ photo, snap, nameOf, refresh, onNoteSaved, onClose }: Props) {
  const [noteText, setNoteText] = useState('');
  const [retry, setRetry] = useState<{ id: string; text: string; message: string } | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [tagText, setTagText] = useState('');
  const [editingLoc, setEditingLoc] = useState(false);
  const [locText, setLocText] = useState(photo.location);
  const [locBase, setLocBase] = useState(photo.locationVersion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [imageResult, setImageResult] = useState<{ url: string; status: 'ready' | 'error' } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const notes = snap.notes.filter((n) => n.photoId === photo.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const mine = photo.uploaderId === snap.me.id;
  const archived = Boolean(snap.trip.archivedAt);
  const api = roomApi(snap.trip.id);
  const image = photoUrl(snap.trip.id, photo.id, photo.rotation);
  const imageStatus = imageResult?.url === image ? imageResult.status : 'loading';

  const act = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await refresh();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitNote = async (e: FormEvent) => {
    e.preventDefault();
    const text = noteText.trim();
    if (busy || !text || archived) return;
    // 请求已保存但响应丢失时，原文重试沿用同一 ID。改写后的内容不能被旧响应吞掉。
    const id = retry?.text === text ? retry.id : newId();
    setBusy(true);
    setSavingNote(true);
    setRetry(null);
    try {
      const saved = await api.addNote(photo.id, id, text);
      onNoteSaved(saved);
      setNoteText('');
    } catch (err) {
      setRetry({ id, text, message: err instanceof Error ? err.message : '备注未能提交' });
    } finally {
      setBusy(false);
      setSavingNote(false);
    }
  };

  const startEditLoc = () => {
    setLocText(photo.location);
    setLocBase(photo.locationVersion);
    setNotice('');
    setEditingLoc(true);
  };

  /** 地点冲突：保留自己输入的内容，告诉用户对方改成了什么；再点一次保存才会覆盖。 */
  const saveLoc = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.setLocation(photo.id, locText, locBase);
      await refresh();
      setEditingLoc(false);
      setNotice('');
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'conflict' && err.current) {
        const cur = err.current as { location: string; locationVersion: number };
        setLocBase(cur.locationVersion);
        setNotice(`对方刚把地点改成「${cur.location || '空'}」。你的输入还在，确认要用你的就再点保存。`);
        await refresh();
      } else {
        setError(err instanceof Error ? err.message : '保存失败');
      }
    } finally {
      setBusy(false);
    }
  };

  const submitTag = async (e: FormEvent) => {
    e.preventDefault();
    if (!tagText.trim()) return;
    if (await act(() => api.addTag(photo.id, tagText))) setTagText('');
  };

  const removePhoto = async () => {
    if (!confirm('删除这张照片？其他成员也会看不到。')) return;
    if (await act(() => api.deletePhoto(photo.id))) onClose();
  };

  return (
    <div className="sheet photo-detail" aria-label="照片详情" role="dialog" aria-modal="true">
      <header className="bar">
        <button className="link" onClick={onClose}>‹ 返回</button>
        {!archived && mine && <button className="link danger" onClick={removePhoto} disabled={busy}>删除照片</button>}
      </header>

      <div className="full">
        <a href={image} target="_blank" rel="noreferrer" style={{ aspectRatio: `${photo.width} / ${photo.height}` }}>
          {imageStatus !== 'ready' && <img src={thumbnailUrl(snap.trip.id, photo.id, photo.rotation)} alt="" />}
          <img key={`${image}:${attempt}`} src={image} alt={photo.location || '照片'} fetchPriority="high" decoding="async"
            style={{ opacity: imageStatus === 'ready' ? 1 : 0 }}
            onLoad={() => setImageResult({ url: image, status: 'ready' })} onError={() => setImageResult({ url: image, status: 'error' })} />
        </a>
        {imageStatus === 'loading' && <span className="photo-loading" role="status">原图加载中…</span>}
        {imageStatus === 'error' && <button type="button" className="photo-retry" onClick={() => {
          setImageResult(null);
          setAttempt((n) => n + 1);
        }}>原图加载失败，点此重试</button>}
      </div>
      <div className="photo-meta muted small">
        <span>{nameOf(photo.uploaderId)} · {fmt(photo.createdAt)}</span>
        {!archived && mine && (
          <button type="button" className="link" aria-label="顺时针旋转 90 度" disabled={busy}
            onClick={() => act(async () => {
              try {
                await api.rotatePhoto(photo.id, photo.rotation);
              } catch (err) {
                if (err instanceof ApiFailure && err.status === 409) await refresh();
                throw err;
              }
            })}>
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 4v6h-6M21 10a9 9 0 1 0-.8 6" />
            </svg>
            旋转
          </button>
        )}
      </div>

      {error && <p className="error">{error}</p>}

      <section>
        <h2>地点</h2>
        {!archived && editingLoc ? (
          <form className="row" onSubmit={saveLoc}>
            <input value={locText} onChange={(e) => setLocText(e.target.value)} maxLength={LIMITS.photoLocation} placeholder="例如：野泽温泉 大汤" autoFocus />
            <button className="btn primary" disabled={busy}>保存</button>
            <button type="button" className="link" onClick={() => { setEditingLoc(false); setNotice(''); }}>取消</button>
          </form>
        ) : (
          <div className="row">
            <span>{photo.location ? photo.location : <span className="muted">还没填</span>}</span>
            {photo.locationUpdatedBy && <span className="muted small">（{nameOf(photo.locationUpdatedBy)} 填写）</span>}
            {!archived && <button className="link" onClick={startEditLoc}>{photo.location ? '修改' : '添加'}</button>}
          </div>
        )}
        {!archived && notice && <p className="notice small">{notice}</p>}
      </section>

      <section>
        <h2>标签</h2>
        <div className="tags">
          {photo.tags.map((t) => (
            <span key={t.text} className="tag" title={`${nameOf(t.addedBy)} 添加`}>
              #{t.text}
              {!archived && <button className="link small" aria-label={`移除标签 ${t.text}`} disabled={busy}
                onClick={() => act(() => api.removeTag(photo.id, t.text))}>×</button>}
            </span>
          ))}
        </div>
        {!archived && <form className="row" onSubmit={submitTag}>
          <input value={tagText} onChange={(e) => setTagText(e.target.value)} maxLength={LIMITS.photoTag} placeholder="加标签，例如：温泉" />
          <button className="btn" disabled={busy || !tagText.trim()}>添加</button>
        </form>}
      </section>

      <section>
        <h2>备注</h2>
        {archived && notes.length === 0 && <p className="muted small">暂无备注</p>}
        <ul className="notes">
          {notes.map((n) => (
            <li key={n.id}>
              <div className="muted small">
                {nameOf(n.authorId)} · {fmt(n.createdAt)}
                {!archived && n.authorId === snap.me.id && (
                  <button className="link small" disabled={busy} onClick={() => act(() => api.deleteNote(n.id))}>删除</button>
                )}
              </div>
              <p>{n.text}</p>
            </li>
          ))}
        </ul>
        {!archived && <form className="col" onSubmit={submitNote}>
          <textarea value={noteText} readOnly={savingNote} onChange={(e) => setNoteText(e.target.value)} maxLength={LIMITS.photoNote} rows={3} placeholder="写点什么…" />
          {retry && retry.text === noteText.trim() && <span className="error small" role="alert">{retry.message}。文字已保留，可重试。</span>}
          <button className="btn primary" disabled={busy || !noteText.trim()}>{savingNote ? '提交中…' : retry?.text === noteText.trim() ? '重试提交' : '添加备注'}</button>
        </form>}
      </section>
    </div>
  );
}
