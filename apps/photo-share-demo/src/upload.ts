import { ApiFailure, attachmentUrl, photoUrl } from './api.ts';
import type { LedgerAttachment, LedgerEntryKind, Photo } from '../shared/types.ts';

/** 用 XHR 上传，是为了拿到上传进度；fetch 在 iPhone Safari 上没有上传进度。 */
export function uploadPhoto(
  roomId: string, id: string, blob: Blob, width: number, height: number, takenAt: string | null,
  onProgress: (ratio: number) => void, signal: AbortSignal,
): Promise<Photo> {
  const url = `${photoUrl(roomId, id)}?w=${width}&h=${height}${takenAt ? `&t=${encodeURIComponent(takenAt)}` : ''}`;
  return uploadJpeg<Photo>(url, blob, signal, onProgress);
}

export function uploadAttachment(
  roomId: string, kind: LedgerEntryKind, entryId: string, id: string, base: string | null, blob: Blob, signal: AbortSignal,
): Promise<LedgerAttachment> {
  const query = new URLSearchParams({ id, base: base ?? '' });
  return uploadJpeg<LedgerAttachment>(`${attachmentUrl(roomId, kind, entryId)}?${query}`, blob, signal);
}

function uploadJpeg<T>(url: string, blob: Blob, signal: AbortSignal, onProgress?: (ratio: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('PUT', url);
    xhr.setRequestHeader('content-type', 'image/jpeg');
    if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data: { error?: string; code?: ApiFailure['code'] } = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* 非 JSON 响应 */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiFailure(xhr.status, data.code ?? 'bad_request', data.error ?? `上传失败（${xhr.status}）`));
    };
    xhr.onerror = () => reject(new ApiFailure(0, 'network', '网络中断，上传没有完成'));
    xhr.ontimeout = () => reject(new ApiFailure(0, 'network', '上传超时'));
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    xhr.timeout = 120_000;
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(blob);
  });
}
