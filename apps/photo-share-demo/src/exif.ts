// 读照片的拍摄时间（EXIF 里的 DateTimeOriginal）。只看 JPEG，读不到就返回 null。
// 这个时间是相机当地时间、不带时区，正好对应"在日本那一天拍的"。
// 只读文件开头 256KB：EXIF 都在文件最前面，不用把整张照片读进内存。

interface Entry { type: number; count: number; valueOff: number }

export async function readTakenAt(file: File): Promise<string | null> {
  try {
    const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 <= v.byteLength) {
      const marker = v.getUint16(off);
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return null; // 到了图像数据，后面不会再有 EXIF
      const len = v.getUint16(off + 2);
      if (marker === 0xffe1 && off + 10 <= v.byteLength && v.getUint32(off + 4) === 0x45786966 /* "Exif" */) {
        return parseTiff(v, off + 10, Math.min(v.byteLength, off + 2 + len));
      }
      off += 2 + len;
    }
  } catch {
    // 文件读不了或格式不对，当作没有拍摄时间
  }
  return null;
}

function parseTiff(v: DataView, start: number, end: number): string | null {
  const size = end - start;
  if (size < 8) return null;
  const little = v.getUint16(start) === 0x4949; // "II" 是小端，"MM" 是大端
  const u16 = (o: number) => v.getUint16(start + o, little);
  const u32 = (o: number) => v.getUint32(start + o, little);
  if (u16(2) !== 42) return null;

  /** 在一个 IFD 里找标签。值不超过 4 字节时直接存在条目里，否则条目里存的是偏移。 */
  const find = (ifd: number, tag: number): Entry | null => {
    if (ifd <= 0 || ifd + 2 > size) return null;
    const n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (e + 12 > size) return null;
      if (u16(e) !== tag) continue;
      const type = u16(e + 2), count = u32(e + 4);
      const bytes = type === 2 ? count : type === 4 ? count * 4 : 0;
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
  const exifPointer = find(ifd0, 0x8769);
  const original = exifPointer ? ascii(find(u32(exifPointer.valueOff), 0x9003)) : null; // DateTimeOriginal
  const raw = original ?? ascii(find(ifd0, 0x0132)); // 退而求其次：DateTime
  const m = raw ? /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(raw) : null;
  if (!m || m[1] === '0000') return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}
