import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { DATA_DIR } from './paths.ts';

// 调整缩放或编码参数时同步更换缓存版本。
export const THUMB_VERSION = 'thumb-400-v1';
export function thumbnailPath(original: string): string {
  // 相册 ID 和账本文件名属于独立的命名空间。
  return path.join(DATA_DIR, 'thumbnails', THUMB_VERSION, path.basename(path.dirname(original)), path.basename(original));
}
const pending = new Map<string, Promise<string>>();
const waiting: Array<() => void> = [];
let active = 0;

async function generate(original: string, target: string, rotation: number): Promise<string> {
  // 小服务器上最多同时解码两张。排队时只持有文件路径。
  if (active < 2) active++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    await mkdir(path.dirname(target), { recursive: true });
    const pipeline = sharp(original, { limitInputPixels: 32_000_000 }).autoOrient();
    if (rotation) pipeline.rotate(rotation).jpeg({ quality: 95, chromaSubsampling: '4:4:4' });
    else pipeline.resize(400, 400, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 });
    await pipeline.toFile(temporary);
    await rename(temporary, target);
    return target;
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    if (rotation) throw error;
    // 旧照片解码异常或缓存盘不可写时，仍可尝试用浏览器打开原图。
    console.warn('生成缩略图失败，回退到原图', error);
    return original;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

function cachedImage(original: string, target: string, rotation: number): Promise<string> {
  const existing = pending.get(target);
  if (existing) return existing;
  const create = () => generate(original, target, rotation);
  const job = stat(target)
    .then((file) => file.size > 0 ? target : create(), create)
    .finally(() => pending.delete(target));
  pending.set(target, job);
  return job;
}

/** 每个角度都从上传原图生成，避免反复旋转导致画质下降。父目录也区分缩略图缓存。 */
export function rotatedPhoto(original: string, rotation: number): Promise<string> {
  if (!rotation) return Promise.resolve(original);
  const target = path.join(DATA_DIR, 'thumbnails', 'rotated-v1-' + rotation, path.basename(original));
  return cachedImage(original, target, rotation);
}

/** 仅接收已通过房间权限和照片 ID 校验的原图路径。 */
export function thumbnail(original: string): Promise<string> {
  return cachedImage(original, thumbnailPath(original), 0);
}

/** 替换或移除小票时，等待正在写入的预览完成后再清理。 */
export async function discardThumbnail(original: string): Promise<void> {
  const target = thumbnailPath(original);
  await pending.get(target);
  await rm(target, { force: true });
}
