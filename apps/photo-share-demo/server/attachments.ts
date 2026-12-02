import fs from 'node:fs';
import path from 'node:path';
import { LEDGER_ATTACHMENT_DIR } from './paths.ts';
import { one, run, commit, randomId, requireWritableRoom } from './store.ts';
import { HttpError } from './http.ts';
import { checkId } from './input.ts';
import type { LedgerAttachment, LedgerEntryKind } from '../shared/types.ts';

interface AttachmentFile extends LedgerAttachment {
  fileKey: string;
}

function getEntryAttachment(roomId: string, kind: LedgerEntryKind, entryId: string): AttachmentFile | null {
  const table = kind === 'expenses' ? 'expenses' : 'repayments';
  const entryColumn = kind === 'expenses' ? 'expense_id' : 'repayment_id';
  const row = one<{ id: string | null; uploaderId: string | null; fileKey: string | null }>(`
    SELECT a.id, a.uploader_id AS uploaderId, a.file_key AS fileKey
      FROM ${table} AS e LEFT JOIN ledger_attachments AS a ON a.${entryColumn} = e.id
     WHERE e.id = ? AND e.room_id = ? AND e.deleted = 0`, checkId(entryId), roomId);
  if (!row) throw new HttpError(404, 'not_found', '找不到这笔账目或还款');
  return row.id && row.uploaderId && row.fileKey ? { id: row.id, uploaderId: row.uploaderId, fileKey: row.fileKey } : null;
}

function imagePath(fileKey: string): string {
  return path.join(LEDGER_ATTACHMENT_DIR, `${fileKey}.jpg`);
}

function removeFile(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch (error) {
    console.warn('清理账本图片文件失败', error);
  }
}

export async function readAttachment(roomId: string, kind: LedgerEntryKind, entryId: string, version: string | null): Promise<Buffer> {
  const attachment = getEntryAttachment(roomId, kind, entryId);
  if (!attachment || (version !== null && version !== attachment.id)) {
    throw new HttpError(404, 'not_found', '图片不存在');
  }
  try {
    return await fs.promises.readFile(imagePath(attachment.fileKey));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, 'not_found', '图片不存在');
    throw error;
  }
}

function checkUploader(attachment: AttachmentFile, userId: string): void {
  if (attachment.uploaderId !== userId) {
    throw new HttpError(403, 'forbidden', '只有上传者可以替换或移除这张图片');
  }
}

export function saveAttachment(
  roomId: string, kind: LedgerEntryKind, entryId: string, userId: string,
  uploadId: string | null, expectedId: string | null, bytes: Buffer,
): LedgerAttachment {
  const id = checkId(uploadId);
  const base = expectedId ? checkId(expectedId) : null;
  requireWritableRoom(roomId);
  const current = getEntryAttachment(roomId, kind, entryId);
  if (current?.id === id) {
    checkUploader(current, userId);
    return { id, uploaderId: userId };
  }
  const isJpeg = bytes.length >= 6 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
  if (!isJpeg) throw new HttpError(400, 'bad_request', '账本图片只接受 JPEG');

  const fileKey = randomId();
  const file = imagePath(fileKey);
  const staged = `${file}.tmp`;
  let wroteFile = false;
  let previousFileKey: string | undefined;
  try {
    commit(roomId, () => {
      const saved = getEntryAttachment(roomId, kind, entryId);
      if (saved) checkUploader(saved, userId);
      if (saved?.id === id) return; // 并发重试仍沿用已经保存的图片。
      if ((saved?.id ?? null) !== base) {
        throw new HttpError(409, 'conflict', '图片刚有变化，请刷新后重试');
      }
      const changed = saved
        ? run('UPDATE OR IGNORE ledger_attachments SET id = ?, file_key = ? WHERE id = ?', id, fileKey, saved.id)
        : run(`INSERT INTO ledger_attachments (id, expense_id, repayment_id, uploader_id, file_key)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
          id, kind === 'expenses' ? entryId : null, kind === 'repayments' ? entryId : null, userId, fileKey);
      if (changed === 0) throw new HttpError(409, 'conflict', '图片 ID 冲突');
      fs.mkdirSync(LEDGER_ATTACHMENT_DIR, { recursive: true });
      try {
        fs.writeFileSync(staged, bytes, { flag: 'wx', flush: true });
        fs.renameSync(staged, file);
        wroteFile = true;
      } catch (error) {
        removeFile(staged);
        throw error;
      }
      previousFileKey = saved?.fileKey;
    });
  } catch (error) {
    // 文件内容已落盘才提交引用。提交失败时清掉无引用的新文件。
    if (wroteFile && !one('SELECT 1 FROM ledger_attachments WHERE file_key = ?', fileKey)) removeFile(file);
    throw error;
  }
  if (previousFileKey) removeFile(imagePath(previousFileKey));
  return { id, uploaderId: userId };
}

export function deleteAttachment(
  roomId: string, kind: LedgerEntryKind, entryId: string, userId: string, expectedId: string | null,
): void {
  const id = checkId(expectedId);
  requireWritableRoom(roomId);
  if (!getEntryAttachment(roomId, kind, entryId)) return;
  const removed = commit(roomId, () => {
    const current = getEntryAttachment(roomId, kind, entryId);
    if (!current) return null;
    checkUploader(current, userId);
    if (current.id !== id) throw new HttpError(409, 'conflict', '图片刚有变化，请刷新后重试');
    run('DELETE FROM ledger_attachments WHERE id = ?', id);
    return current.fileKey;
  });
  if (removed) removeFile(imagePath(removed));
}
