interface Entry { type: number; count: number; valueOff: number }
interface ExifInfo {
  takenAt: string | null;
  orientation: number;
  offset: number;
  little: boolean;
}

// 选片和上传共用读取结果，只缓存元数据，不保留文件头。
const cache = new WeakMap<File, Promise<ExifInfo | null>>();

function metadata(file: File) {
  let pending = cache.get(file);
  if (!pending) {
    pending = readExif(file);
    cache.set(file, pending);
  }
  return pending;
}

export async function readTakenAt(file: File): Promise<string | null> {
  return (await metadata(file))?.takenAt ?? null;
}

export async function imageForDecode(file: File): Promise<{ source: Blob; orientation: number }> {
  const info = await metadata(file);
  if (!info || info.orientation === 1) return { source: file, orientation: 1 };

  // 仅替换主图方向的两个字节，让浏览器按原始像素解码，避免重复旋转。
  const { offset, little, orientation } = info;
  const normal = new Uint8Array(little ? [1, 0] : [0, 1]);
  const source = new Blob([file.slice(0, offset), normal, file.slice(offset + 2)], { type: 'image/jpeg' });
  return { source, orientation };
}

async function readExif(file: File): Promise<ExifInfo | null> {
  try {
    const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 <= v.byteLength) {
      const marker = v.getUint16(off);
      if (marker === 0xffff) { off++; continue; } // JPEG 标记前的填充字节
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda || marker === 0xffd9) return null;
      const len = v.getUint16(off + 2);
      const end = off + 2 + len;
      if (len < 2 || end > v.byteLength) return null;
      if (marker === 0xffe1 && len >= 8 && v.getUint32(off + 4) === 0x45786966 && v.getUint16(off + 8) === 0) {
        const info = parseTiff(v, off + 10, end);
        if (info) return info;
      }
      off = end;
    }
  } catch {
    // 文件头无法解析时交给浏览器直接解码。
  }
  return null;
}

function parseTiff(v: DataView, start: number, end: number): ExifInfo | null {
  const size = end - start;
  if (size < 8) return null;
  const order = v.getUint16(start);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const little = order === 0x4949;
  const u16 = (o: number) => v.getUint16(start + o, little);
  const u32 = (o: number) => v.getUint32(start + o, little);
  if (u16(2) !== 42) return null;

  /** 在一个 IFD 里找标签。值不超过 4 字节时直接存在条目里，否则条目里存的是偏移。 */
  const find = (ifd: number, tag: number): Entry | null => {
    if (ifd < 8 || ifd + 2 > size) return null;
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (e + 12 > size) return null;
      if (u16(e) !== tag) continue;
      const type = u16(e + 2), count = u32(e + 4);
      const bytes = type === 2 ? count : type === 3 ? count * 2 : type === 4 ? count * 4 : 0;
      return { type, count, valueOff: bytes <= 4 ? e + 8 : u32(e + 8) };
    }
    return null;
  };
  const ascii = (entry: Entry | null): string | null => {
    if (!entry || entry.type !== 2) return null;
    let s = '';
    for (let i = 0; i < entry.count && entry.valueOff + i < size; i++) {
      const c = v.getUint8(start + entry.valueOff + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  };

  const ifd0 = u32(4);
  const direction = find(ifd0, 0x0112);
  const value = direction?.type === 3 && direction.count === 1 ? u16(direction.valueOff) : 1;
  const orientation = value >= 1 && value <= 8 ? value : 1;
  const exifPointer = find(ifd0, 0x8769);
  const original = exifPointer?.type === 4 && exifPointer.count === 1
    ? ascii(find(u32(exifPointer.valueOff), 0x9003)) : null; // DateTimeOriginal
  const raw = original ?? ascii(find(ifd0, 0x0132)); // 退而求其次：DateTime
  const m = raw ? /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(raw) : null;
  const takenAt = m && m[1] !== '0000' ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
  return { takenAt, orientation, offset: start + (direction?.valueOff ?? 0), little };
}
