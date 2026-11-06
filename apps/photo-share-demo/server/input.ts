// 校验客户端发来的数据。不合格就抛 400，错误文字直接显示给用户看。
import { HttpError } from './http.ts';

const ID_RE = /^[a-f0-9-]{16,40}$/;

function bad(message: string): HttpError {
  return new HttpError(400, 'bad_request', message);
}

/** ID 由客户端生成（见 src/api.ts 的 newId），只接受十六进制。 */
export function checkId(id: unknown): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw bad('ID 格式不对');
  return id;
}

/** 去掉首尾空格的文字。不传或传 null 当作空字符串。 */
export function text(v: unknown, max: number, label: string, required = false): string {
  if (v !== undefined && v !== null && typeof v !== 'string') throw bad(`${label}格式不对`);
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw bad(`${label}不能为空`);
  if (s.length > max) throw bad(`${label}最多 ${max} 个字`);
  return s;
}

export function int(v: unknown, min: number, max: number, label: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad(`${label}不对`);
  return v;
}

export function oneOf<T extends string>(v: unknown, options: readonly T[], label: string): T {
  if (typeof v !== 'string' || !(options as readonly string[]).includes(v)) throw bad(`${label}不对`);
  return v as T;
}

export function obj(v: unknown, label = '请求'): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${label}格式不对`);
  return v as Record<string, unknown>;
}
