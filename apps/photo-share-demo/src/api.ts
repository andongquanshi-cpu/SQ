import type {
  Account, ApiError, Expense, ExpenseInput, LedgerEntryKind, Note, Photo, PlanInput, PlanItem, Repayment, RoomSettingsInput,
  RoomSummary, TripInfo, TripSnapshot,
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

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal,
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
  me: (signal?: AbortSignal) => call<Account>('GET', '/me', undefined, signal),
  login: (name: string, pin: string) => call<Account>('POST', '/login', { name, pin }),
  register: (name: string, pin: string, access: 'beta' | 'room', code: string) =>
    call<{ account: Account; roomId: string | null }>('POST', '/register', { name, pin, access, code }),
  logout: () => call<Ok>('POST', '/logout'),
  changePin: (currentPin: string, newPin: string) => call<Ok>('POST', '/me/pin', { currentPin, newPin }),
  rooms: (signal?: AbortSignal) => call<RoomSummary[]>('GET', '/rooms', undefined, signal),
  createRoom: (id: string, name: string, capacity: number) => call<RoomSummary>('POST', '/rooms', { id, name, capacity }),
  joinRoom: (code: string) => call<RoomSummary>('POST', '/rooms/join', { code }),
};

function roomPath(id: string): string {
  return `/rooms/${encodeURIComponent(id)}`;
}

export function photoUrl(roomId: string, photoId: string, rotation = 0): string {
  return `/api${roomPath(roomId)}/photos/${encodeURIComponent(photoId)}${rotation ? `?r=${rotation}` : ''}`;
}

export function thumbnailUrl(roomId: string, photoId: string, rotation = 0): string {
  return `${photoUrl(roomId, photoId)}?size=thumb${rotation ? `&r=${rotation}` : ''}`;
}

function attachmentPath(kind: LedgerEntryKind, entryId: string): string {
  return `/${kind}/${encodeURIComponent(entryId)}/attachment`;
}

export function attachmentUrl(roomId: string, kind: LedgerEntryKind, entryId: string, attachmentId?: string): string {
  const path = `/api${roomPath(roomId)}${attachmentPath(kind, entryId)}`;
  return attachmentId === undefined ? path : `${path}?v=${encodeURIComponent(attachmentId)}`;
}

export function roomApi(id: string) {
  const path = roomPath(id);
  const request = <T>(method: string, suffix: string, body?: unknown, signal?: AbortSignal) =>
    call<T>(method, path + suffix, body, signal);

  return {
    snapshot: (signal?: AbortSignal) => request<TripSnapshot>('GET', '/snapshot', undefined, signal),
    eventsUrl: `/api${path}/events`,
    updateRoom: (input: RoomSettingsInput, baseVersion: number) =>
      request<TripInfo>('PUT', '', { ...input, baseVersion }),
    archive: (baseVersion: number, ackUnsettled: boolean) =>
      request<RoomSummary>('POST', '/archive', { baseVersion, ackUnsettled }),
    restore: () => request<RoomSummary>('POST', '/restore'),

    rotatePhoto: (id: string, rotation: number) => request<Photo>('POST', `/photos/${id}/rotate`, { rotation }),
    deletePhoto: (id: string) => request<Ok>('DELETE', `/photos/${id}`),
    addNote: (photoId: string, id: string, text: string) => request<Note>('POST', `/photos/${photoId}/notes`, { id, text }),
    deleteNote: (id: string) => request<Ok>('DELETE', `/notes/${id}`),
    setLocation: (photoId: string, location: string, baseVersion: number) =>
      request<Photo>('POST', `/photos/${photoId}/location`, { location, baseVersion }),
    addTag: (photoId: string, text: string) => request<Photo>('POST', `/photos/${photoId}/tags`, { text }),
    removeTag: (photoId: string, text: string) => request<Photo>('POST', `/photos/${photoId}/tags/remove`, { text }),

    createPlan: (id: string, input: PlanInput) => request<PlanItem>('POST', '/plans', { id, ...input }),
    updatePlan: (id: string, input: PlanInput, baseVersion: number) =>
      request<PlanItem>('PUT', `/plans/${id}`, { ...input, baseVersion }),
    deletePlan: (id: string) => request<Ok>('DELETE', `/plans/${id}`),

    createExpense: (id: string, input: ExpenseInput) => request<Expense>('POST', '/expenses', { id, ...input }),
    updateExpense: (id: string, input: ExpenseInput, baseVersion: number) =>
      request<Expense>('PUT', `/expenses/${id}`, { ...input, baseVersion }),
    voidExpense: (id: string) => request<Ok>('DELETE', `/expenses/${id}`),
    createRepayment: (id: string, fromId: string, toId: string, amountFen: number, suggestionVersion?: number) =>
      request<Repayment>('POST', '/repayments', { id, fromId, toId, amountFen, suggestionVersion }),
    undoRepayment: (id: string) => request<Ok>('DELETE', `/repayments/${id}`),
    deleteAttachment: (kind: LedgerEntryKind, entryId: string, attachmentId: string) =>
      request<Ok>('DELETE', `${attachmentPath(kind, entryId)}?id=${encodeURIComponent(attachmentId)}`),
  };
}
