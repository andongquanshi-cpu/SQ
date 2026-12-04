import { imageForDecode } from './exif.ts';

// 上传前统一转成 JPEG，HEIC 等格式仍由浏览器解码。
const MAX_SIDE = 2560;
const QUALITY = 0.85;

export interface PreparedImage {
  blob: Blob;
  width: number;
  height: number;
  previewUrl: string;
  takenAt: string | null;
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('这台手机的浏览器打不开这个图片格式'));
    };
    img.src = url;
  });
}

// w、h 是缩放后的原始像素尺寸。方向 5–8 会交换画布宽高。
export function orientationTransform(orientation: number, w: number, h: number) {
  let matrix: [number, number, number, number, number, number];
  switch (orientation) {
    case 2: matrix = [-1, 0, 0, 1, w, 0]; break;
    case 3: matrix = [-1, 0, 0, -1, w, h]; break;
    case 4: matrix = [1, 0, 0, -1, 0, h]; break;
    case 5: matrix = [0, 1, 1, 0, 0, 0]; break;
    case 6: matrix = [0, 1, -1, 0, h, 0]; break;
    case 7: matrix = [0, -1, -1, 0, h, w]; break;
    case 8: matrix = [0, -1, 1, 0, 0, w]; break;
    default: matrix = [1, 0, 0, 1, 0, 0];
  }
  const swap = matrix[0] === 0;
  return { width: swap ? h : w, height: swap ? w : h, matrix };
}

export async function prepareImage(file: File, takenAt: string | null): Promise<PreparedImage> {
  const image = await encodeJpeg(file);
  return { ...image, previewUrl: URL.createObjectURL(image.blob), takenAt };
}

export async function encodeJpeg(file: File) {
  const { source, orientation } = await imageForDecode(file);
  const img = await loadImage(source);
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const { width, height, matrix } = orientationTransform(orientation, w, h);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法处理图片');
  ctx.setTransform(...matrix);
  ctx.drawImage(img, 0, 0, w, h);

  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', QUALITY));
  if (!blob) throw new Error('图片转换失败');
  return { blob, width, height };
}
