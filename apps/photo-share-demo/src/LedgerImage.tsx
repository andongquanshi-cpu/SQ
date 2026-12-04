import { useEffect, useRef, useState } from 'react';
import { ApiFailure, attachmentUrl, newId, roomApi } from './api.ts';
import { encodeJpeg } from './image.ts';
import { uploadAttachment } from './upload.ts';
import { errorText, InlineConfirm, Sheet, useAction } from './ui.tsx';
import type { LedgerAttachment, LedgerEntryKind, TripSnapshot } from '../shared/types.ts';

type Draft = { file: File; id: string; base: string | null };
export type LedgerImageFailure = { entryId: string; draft: Draft; message: string };
type Refresh = () => Promise<void>;

// 预览和上传共用一次方向校正与压缩。换图后旧文件可随草稿一起释放。
const encoded = new WeakMap<File, Promise<Blob>>();
function ledgerJpeg(file: File) {
  let pending = encoded.get(file);
  if (!pending) {
    pending = encodeJpeg(file).then(image => image.blob).catch(error => {
      encoded.delete(file);
      throw error;
    });
    encoded.set(file, pending);
  }
  return pending;
}

function LocalPreview({ file }: { file: File }) {
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    let disposed = false;
    let url = '';
    ledgerJpeg(file).then(blob => {
      if (disposed) return;
      url = URL.createObjectURL(blob);
      setPreview({ file, url });
    }, () => {
      if (!disposed) setPreview({ file, url: '' });
    });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]);
  if (preview?.file !== file) return <span className="muted small" role="status">图片处理中…</span>;
  if (!preview.url) return <span className="error small" role="alert">图片无法读取，请重新选择</span>;
  return <img src={preview.url} alt="本机预览" />;
}

function LedgerPreview({ original, preview }: { original: string; preview?: File }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  return (
    <div className="ledger-image-view">
      <a className="ledger-image-preview" href={original} target="_blank" rel="noreferrer" aria-label="查看图片原图">
        {status !== 'ready' && preview && <LocalPreview file={preview} />}
        <img key={attempt} src={`${original}&size=thumb`} alt="图片备注" decoding="async"
          hidden={status !== 'ready'} onLoad={() => setStatus('ready')} onError={() => setStatus('error')} />
        {status === 'loading' && !preview && <span className="muted small" role="status">图片加载中…</span>}
        {status === 'error' && <span className="small">查看原图</span>}
      </a>
      {status === 'error' && (
        <button type="button" className="link small" onClick={() => {
          setStatus('loading');
          setAttempt((n) => n + 1);
        }}>预览加载失败，点此重试</button>
      )}
    </div>
  );
}

function useImageUpload(roomId: string, kind: LedgerEntryKind) {
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);

  const upload = async (entryId: string, draft: Draft) => {
    if (!mounted.current) throw new DOMException('页面已关闭', 'AbortError');
    const controller = new AbortController();
    active.current = controller;
    try {
      const blob = await ledgerJpeg(draft.file);
      return await uploadAttachment(roomId, kind, entryId, draft.id, draft.base, blob, controller.signal);
    } finally {
      if (active.current === controller) active.current = null;
    }
  };
  return upload;
}

/** 创建记录之后再提交选中的图片。失败时交给已保存的记录继续重试。 */
export function useNewLedgerImage(roomId: string, kind: LedgerEntryKind) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const upload = useImageUpload(roomId, kind);
  const choose = (file: File | null) => setDraft(file ? { file, id: newId(), base: null } : null);
  const save = async (entryId: string): Promise<LedgerImageFailure | null> => {
    if (!draft) return null;
    try {
      await upload(entryId, draft);
      return null;
    } catch (error) {
      return { entryId, draft, message: errorText(error, '图片上传失败') };
    }
  };
  return { file: draft?.file ?? null, choose, save };
}

export function LedgerImagePicker({ file, label, disabled, onSelect }: {
  file: File | null;
  label: string;
  disabled: boolean;
  onSelect: (file: File | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="ledger-image-picker">
      <button className="btn small" type="button" disabled={disabled} onClick={() => input.current?.click()}>{label}</button>
      <input ref={input} type="file" accept="image/*" aria-label="选择备注图片" disabled={disabled} hidden
        onChange={(event) => {
          const selected = event.target.files?.[0];
          event.target.value = '';
          if (selected) onSelect(selected);
        }} />
      {file && (
        <>
          <LocalPreview file={file} />
          <span className="muted small ledger-image-file">{file.name}</span>
          <button className="link small" type="button" disabled={disabled} onClick={() => onSelect(null)}>放弃上传</button>
        </>
      )}
    </div>
  );
}

export function LedgerImagePanel({ snap, kind, entryId, attachment, refresh, failed, onBusyChange }: {
  snap: TripSnapshot;
  kind: LedgerEntryKind;
  entryId: string;
  attachment: LedgerAttachment | null;
  refresh: Refresh;
  failed?: LedgerImageFailure;
  onBusyChange?: (busy: boolean) => void;
}) {
  const roomId = snap.trip.id;
  const [draft, setDraft] = useState<Draft | null>(failed?.draft ?? null);
  const [local, setLocal] = useState<{ value: LedgerAttachment | null; version: number; file?: File } | null>(null);
  const { busy, error, setError, run } = useAction();
  const [showFailure, setShowFailure] = useState(Boolean(failed));
  const upload = useImageUpload(roomId, kind);
  const current = local?.version === snap.version ? local.value : attachment;
  const archived = Boolean(snap.trip.archivedAt);
  const allowed = !archived && (!current || current.uploaderId === snap.me.id);
  const retryDraft = draft && (draft.base === (current?.id ?? null) || draft.id === current?.id) ? draft : null;
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  const save = (next: Draft) => {
    setShowFailure(false);
    return run(async () => {
      try {
        setLocal({ value: await upload(entryId, next), version: snap.version, file: next.file });
        setDraft(null);
      } catch (err) {
        if (err instanceof ApiFailure && (err.status === 403 || err.status === 409)) await refresh();
        throw err;
      }
      await refresh();
    });
  };

  const choose = (file: File | null) => {
    setShowFailure(false);
    setError('');
    if (!file) {
      setDraft(null);
      return;
    }
    const next = { file, id: newId(), base: current?.id ?? null };
    setDraft(next);
    void save(next);
  };

  const remove = (image: LedgerAttachment) => run(async () => {
    try {
      await roomApi(roomId).deleteAttachment(kind, entryId, image.id);
    } catch (err) {
      if (err instanceof ApiFailure && (err.status === 403 || err.status === 409)) await refresh();
      throw err;
    }
    setLocal({ value: null, version: snap.version });
    await refresh();
  });

  return (
    <div className="field ledger-image">
      <span>图片备注</span>
      {current && (
        <LedgerPreview key={current.id} original={attachmentUrl(roomId, kind, entryId, current.id)}
          preview={local?.value?.id === current.id ? local.file : draft?.id === current.id ? draft.file : undefined} />
      )}
      {!current && archived && <span className="muted small">无图片</span>}
      {allowed && (
        <LedgerImagePicker file={draft?.file ?? null} label={draft ? '重选图片' : current ? '更换图片' : '添加图片'}
          disabled={busy} onSelect={choose} />
      )}
      {allowed && retryDraft && !busy && <button className="btn small" type="button" onClick={() => save(retryDraft)}>重试上传</button>}
      {allowed && draft && !retryDraft && <span className="muted small">这笔记录的图片已更新，请重选图片。</span>}
      {allowed && current && <InlineConfirm label="移除图片" confirmLabel="确定移除图片" disabled={busy} onConfirm={() => remove(current)} />}
      {busy && <span className="muted small" role="status">正在处理图片…</span>}
      {(error || (showFailure && failed?.message)) && (
        <span className="error small" role="alert">{error || `图片上传未完成。 ${failed?.message}`}</span>
      )}
    </div>
  );
}

export function LedgerImageRetry({ snap, kind, failed, refresh, onClose }: {
  snap: TripSnapshot;
  kind: LedgerEntryKind;
  failed: LedgerImageFailure;
  refresh: Refresh;
  onClose: () => void;
}) {
  const title = kind === 'expenses' ? '账目已保存' : '还款已保存';
  const attachment = snap[kind].find((entry) => entry.id === failed.entryId)?.attachment ?? null;
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title={title} onBack={() => { if (!busy) onClose(); }}>
      <LedgerImagePanel snap={snap} kind={kind} entryId={failed.entryId} attachment={attachment} failed={failed} refresh={refresh} onBusyChange={setBusy} />
    </Sheet>
  );
}
