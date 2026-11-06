import type {
  ApiError, Expense, ExpenseInput, Note, Photo, PlanInput, PlanItem, Repayment, RoomSettingsInput, TripInfo, TripSnapshot,
} from '../shared/types.ts';

export class ApiFailure extends Error {
  status: number;
  code: ApiError['code'] | 'network';
  current?: unknown;
  constructor(status: number, code: ApiFailure['code'], message: string, current?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.current = current;
  }
}

/** 局域网 http 下 iPhone 没有 crypto.randomUUID，用 getRandomValues 生成 32 位十六进制 ID。 */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiFailure(0, 'network', '网络不通，稍后重试');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data as Partial<ApiError>;
    throw new ApiFailure(res.status, e.code ?? 'bad_request', e.error ?? `请求失败（${res.status}）`, e.current);
  }
  return data as T;
}

type Ok = { ok: true };

export const api = {
  login: (name: string, pin: string, inviteCode: string) =>
    call<TripSnapshot>('POST', '/login', { name, pin, inviteCode: inviteCode || undefined }),
  logout: () => call<Ok>('POST', '/logout'),
  snapshot: () => call<TripSnapshot>('GET', '/snapshot'),
  changePin: (currentPin: string, newPin: string) => call<Ok>('POST', '/me/pin', { currentPin, newPin }),
  updateRoom: (input: RoomSettingsInput, baseVersion: number) => call<TripInfo>('PUT', '/room', { ...input, baseVersion }),

  deletePhoto: (id: string) => call<Ok>('DELETE', `/photos/${id}`),
  addNote: (photoId: string, id: string, text: string) => call<Note>('POST', `/photos/${photoId}/notes`, { id, text }),
  deleteNote: (id: string) => call<Ok>('DELETE', `/notes/${id}`),
  setLocation: (photoId: string, location: string, baseVersion: number) =>
    call<Photo>('POST', `/photos/${photoId}/location`, { location, baseVersion }),
  addTag: (photoId: string, text: string) => call<Photo>('POST', `/photos/${photoId}/tags`, { text }),
  removeTag: (photoId: string, text: string) => call<Photo>('POST', `/photos/${photoId}/tags/remove`, { text }),

  createPlan: (id: string, input: PlanInput) => call<PlanItem>('POST', '/plans', { id, ...input }),
  updatePlan: (id: string, input: PlanInput, baseVersion: number) => call<PlanItem>('PUT', `/plans/${id}`, { ...input, baseVersion }),
  deletePlan: (id: string) => call<Ok>('DELETE', `/plans/${id}`),

  createExpense: (id: string, input: ExpenseInput) => call<Expense>('POST', '/expenses', { id, ...input }),
  updateExpense: (id: string, input: ExpenseInput, baseVersion: number) =>
    call<Expense>('PUT', `/expenses/${id}`, { ...input, baseVersion }),
  voidExpense: (id: string) => call<Ok>('DELETE', `/expenses/${id}`),
  createRepayment: (id: string, fromId: string, toId: string, amountFen: number) =>
    call<Repayment>('POST', '/repayments', { id, fromId, toId, amountFen }),
  undoRepayment: (id: string) => call<Ok>('DELETE', `/repayments/${id}`),
};
