// 旅行日期：日期都用 'YYYY-MM-DD' 字符串，按日历日计算，不受手机时区影响。
export const MAX_DAYS = 60;
const WEEK = '日一二三四五六';

function parts(key: string): [number, number, number] {
  const [y, m, d] = key.split('-').map(Number);
  return [y, m, d];
}

function utc(key: string): number {
  const [y, m, d] = parts(key);
  return Date.UTC(y, m - 1, d);
}

/** 是不是一个真实存在的日期，例如 '2027-02-30' 不算。 */
export function isDateKey(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = parts(v);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** b 比 a 晚几天（同一天是 0）。 */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b) - utc(a)) / 86_400_000);
}

export function addDays(key: string, n: number): string {
  return new Date(utc(key) + n * 86_400_000).toISOString().slice(0, 10);
}

/** 手机当地的日期。 */
export function localDateKey(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 手机当地时间，'YYYY-MM-DDTHH:MM:SS'。 */
export function localStamp(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${localDateKey(d)}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** '2027-01-16' → '1月16日' */
export function monthDay(key: string): string {
  const [, m, d] = parts(key);
  return `${m}月${d}日`;
}

/** '2027-01-16' → '周六' */
export function weekday(key: string): string {
  return `周${WEEK[new Date(utc(key)).getUTCDay()]}`;
}
