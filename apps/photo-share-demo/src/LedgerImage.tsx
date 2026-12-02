import { useEffect, useRef, useState } from 'react';
import { ApiFailure, attachmentUrl, newId, roomApi } from './api.ts';
import { prepareImage } from './image.ts';
import { uploadAttachment } from './upload.ts';
import { errorText, InlineConfirm, Sheet, useAction } from './ui.tsx';
import type { LedgerAttachment, LedgerEntryKind, TripSnapshot } from '../shared/types.ts';

type Draft = { file: File; id: string; base: string | null };
export type LedgerImageFailure = { entryId: string; draft: Draft; message: string };
type Refresh = () => Promise<void>;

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
      const image = await prepareImage(draft.file, null);
      URL.revokeObjectURL(image.previewUrl);
      return await uploadAttachment(roomId, kind, entryId, draft.id, draft.base, image.blob, controller.signal);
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
  const [local, setLocal] = useState<{ value: LedgerAttachment | null; version: number } | null>(null);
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
        setLocal({ value: await upload(entryId, next), version: snap.version });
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
        <a className="ledger-image-preview" href={attachmentUrl(roomId, kind, entryId, current.id)}
          target="_blank" rel="noreferrer" aria-label="查看图片原图">
          <img src={attachmentUrl(roomId, kind, entryId, current.id)} alt="图片备注" />
        </a>
      )}
      {!current && archived && <span className="muted small">无图片</span>}
      {allowed && (
        <LedgerImagePicker file={draft?.file ?? null} label={draft ? '重选图片' : current ? '更换图片' : '添加图片'}
          disabled={busy} onSelect={choose} />
      )}
      {allowed && retryDraft && <button className="btn small" type="button" disabled={busy} onClick={() => save(retryDraft)}>重试上传</button>}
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
