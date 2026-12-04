import { existsSync, readFileSync } from 'node:fs';
import { writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './paths.ts';
import { CURRENCIES, crossRates, DEFAULT_RATE_DATE, DEFAULT_RATES, validRate } from '../shared/money.ts';
import { isDateKey } from '../shared/days.ts';
import type { Currency } from '../shared/types.ts';

const source = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const file = path.join(DATA_DIR, 'ecb-daily.xml');
let current = { date: DEFAULT_RATE_DATE, rates: DEFAULT_RATES };

export function parseReference(xml: string) {
  const date = xml.match(/<Cube\s+time=['"]([0-9-]+)['"]/)?.[1];
  if (!date || !isDateKey(date) || date > new Date().toISOString().slice(0, 10)) throw Error('报价日期无效');
  const perEuro = new Map<string, number>([['EUR', 1]]);
  for (const [, code, rate] of xml.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) {
    perEuro.set(code, Number(rate));
  }
  const quotes = Object.fromEntries(perEuro) as Record<Currency, number>;
  const rates = crossRates(quotes);
  if (!CURRENCIES.every(c => quotes[c] > 0 && validRate(c, rates[c]))) throw Error('报价不完整');
  return { date, rates };
}

export function referenceRates() {
  return current;
}

// 每六小时尝试更新，网络故障时继续使用最近一次完整报价。用户请求不等待远端。
export async function updateRates() {
  const response = await fetch(source, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw Error('ECB HTTP ' + response.status);
  const xml = await response.text();
  const next = parseReference(xml);
  if (next.date < current.date) return;
  current = next;
  const temp = file + '.' + process.pid + '.tmp';
  try {
    await writeFile(temp, xml);
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

export function startRates() {
  if (existsSync(file)) {
    try {
      const cached = parseReference(readFileSync(file, 'utf8'));
      if (cached.date >= current.date) current = cached;
    } catch { console.warn('参考汇率缓存无效，使用内置报价'); }
  }
  if (process.env.FX_OFFLINE === '1') return;
  const tick = () => void updateRates().catch(() => console.warn('汇率更新失败，继续使用 ' + current.date + ' 的参考汇率'));
  tick();
  setInterval(tick, 6 * 60 * 60 * 1000).unref();
}
