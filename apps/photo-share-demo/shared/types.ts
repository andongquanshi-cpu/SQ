// 前后端共用的数据结构：服务端接口返回的就是这些。
// 金额一律用整数存最小单位：人民币是"分"，日元是"元"。汇率指"1 日元 = 多少人民币元"。

export interface Account {
  id: string;
  name: string;
}

export interface Member extends Account {
  joinedAt: string;
}

export interface RoomSummary {
  id: string;
  name: string;
  destination: string;
  capacity: number;
  memberCount: number;
  role: 'owner' | 'member';
  archivedAt: string | null;
}

/** 房间设置。出发日期没定时 startDate 是 null，行程按"第 N 天"显示。 */
export interface TripInfo {
  id: string;
  name: string;
  destination: string;
  capacity: number;
  ownerId: string | null;
  archivedAt: string | null;
  /** 出发当天，'YYYY-MM-DD'。 */
  startDate: string | null;
  /** 一共玩几天，1–60。 */
  dayCount: number;
  /** 记账时日元换人民币的默认汇率，例如 0.048。每笔费用另外保存自己用的汇率。 */
  jpyRate: number;
  /** 改房间设置时带上，用来发现两个人同时在改。 */
  settingsVersion: number;
  /** 进行中且还有空位时，只向房主显示。 */
  inviteCode: string | null;
}

export interface Note {
  id: string;
  photoId: string;
  authorId: string;
  text: string;
  createdAt: string;
  updatedAt: string;
  deleted: boolean;
}

export interface Tag {
  text: string;
  addedBy: string;
  addedAt: string;
}

export interface Photo {
  id: string;
  uploaderId: string;
  createdAt: string;
  /** 拍摄时间，手机当地时间 'YYYY-MM-DDTHH:MM:SS'。读不到时用文件的修改时间；更早上传的照片是 null，按 createdAt 算。 */
  takenAt: string | null;
  width: number;
  height: number;
  location: string;
  locationVersion: number;
  locationUpdatedBy: string | null;
  tags: Tag[];
  deleted: boolean;
}

export type PlanStatus = 'plan' | 'done' | 'cancel';

export interface PlanItem {
  id: string;
  /** 第几天：0 是出发前，1 是第一天。 */
  day: number;
  /** 'HH:MM'；空字符串表示时间待定。 */
  time: string;
  title: string;
  place: string;
  note: string;
  status: PlanStatus;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export type Currency = 'CNY' | 'JPY';
export type SplitMode = 'equal' | 'one' | 'custom';
export type LedgerEntryKind = 'expenses' | 'repayments';

export interface LedgerAttachment {
  id: string;
  uploaderId: string;
}

export interface Expense {
  id: string;
  /** 第几天：0 是出发前，1 是第一天。 */
  day: number;
  name: string;
  /** shared/money.ts 里 CATEGORIES 之一。 */
  category: string;
  currency: Currency;
  /** 原币金额，最小单位：人民币是分，日元是元。 */
  amount: number;
  /** 这一笔用的汇率（1 日元 = 多少元）。人民币费用是 1。 */
  rate: number;
  /** 换算成人民币后的金额，分。 */
  cnyFen: number;
  payerId: string;
  splitMode: SplitMode;
  /** 这笔账的分摊名单及金额，分。合计一定等于 cnyFen。 */
  shares: Record<string, number>;
  attachment: LedgerAttachment | null;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Repayment {
  id: string;
  fromId: string;
  toId: string;
  amountFen: number;
  attachment: LedgerAttachment | null;
  createdBy: string;
  createdAt: string;
}

export interface Ledger {
  /** 旅行总支出（不含还款），分。 */
  totalFen: number;
  /** 每个成员的净额，分。正数表示别人还欠他钱，负数表示他还欠别人。所有人合计为 0。 */
  balances: Record<string, number>;
}

export interface TripSnapshot {
  trip: TripInfo;
  me: Member;
  members: Member[];
  photos: Photo[];
  notes: Note[];
  plans: PlanItem[];
  expenses: Expense[];
  repayments: Repayment[];
  ledger: Ledger;
  version: number;
}

// ---- 写接口的请求体 ----

export interface PlanInput {
  day: number;
  time: string;
  title: string;
  place: string;
  note: string;
  status: PlanStatus;
}

export type SplitInput =
  | { mode: 'equal'; participantIds: string[] }
  | { mode: 'one'; userId: string }
  | { mode: 'custom'; shares: Record<string, number> };

export interface ExpenseInput {
  day: number;
  name: string;
  category: string;
  currency: Currency;
  /** 原币最小单位，正整数。 */
  amount: number;
  /** 1 日元 = 多少元。人民币费用传 1。 */
  rate: number;
  payerId: string;
  split: SplitInput;
}

export interface RoomSettingsInput {
  name: string;
  destination: string;
  startDate: string | null;
  dayCount: number;
  jpyRate: number;
}

export interface ApiError {
  error: string;
  code: 'unauthorized' | 'forbidden' | 'trip_full' | 'conflict' | 'bad_request' | 'not_found' | 'too_large';
  /** 版本冲突时，服务器上现在的内容。 */
  current?: unknown;
}
