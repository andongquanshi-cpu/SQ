// 前后端共用的数据结构：服务端接口返回的就是这些。
// 金额用整数存最小单位。汇率指 1 单位外币可兑换的人民币元数。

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
  defaultCurrency: Currency;
  rates: Record<Currency, number>;
  rateDate: string;
  fixedCurrencies: Currency[];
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
  rotation: number;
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

export type Currency = 'CNY' | 'JPY' | 'KRW' | 'THB' | 'USD' | 'EUR' | 'HKD';
export type RateSource = 'actual' | 'manual' | 'reference';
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
  /** 记账时的折算率。人民币费用是 1。 */
  rate: number;
  rateSource: RateSource;
  /** 原币总额未单独填写，编辑时继续随明细合计。 */
  derivedTotal: boolean;
  splitCurrency: Currency;
  /** 自定义外币分摊时保存小票明细，其他情况为 null。 */
  originalShares: Record<string, number> | null;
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
  /** 净额，单位为分，正数应收、负数应付。全房合计为 0，普通成员的快照仅包含本人。 */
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
  /** 只包含当前成员作为付款人或收款人的记录及建议。 */
  repayments: Repayment[];
  suggestions: Pick<Repayment, 'fromId' | 'toId' | 'amountFen'>[];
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
  | { mode: 'custom'; currency?: Currency; shares: Record<string, number> };

export interface ExpenseInput {
  day: number;
  name: string;
  category: string;
  currency: Currency;
  /** 原币最小单位，同币种自定义分摊时可传 0 由明细合计。 */
  amount: number;
  /** 1 单位原币折合的人民币元数。 */
  rate: number;
  paidFen?: number;
  rateSource?: RateSource;
  payerId: string;
  split: SplitInput;
}

export interface RoomSettingsInput {
  name: string;
  destination: string;
  startDate: string | null;
  dayCount: number;
  jpyRate: number;
  defaultCurrency?: Currency;
  rates?: Partial<Record<Currency, number | null>>;
}

export interface ApiError {
  error: string;
  code: 'unauthorized' | 'forbidden' | 'trip_full' | 'conflict' | 'bad_request' | 'not_found' | 'too_large';
  /** 版本冲突时，服务器上现在的内容。 */
  current?: unknown;
}
