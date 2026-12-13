import { installBillCategories } from './wechatBill';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { z } from 'zod';
import type { Transaction, Wallet, Category, Platform, Budget, Subscription } from '@/types';
import { DEFAULT_CATEGORIES, DEFAULT_PLATFORMS } from './defaults';
import { getUserDataKey, STORAGE_KEYS, USER_DATA_KEYS as keys } from './storage';

export interface Book {
  transactions: Transaction[];
  wallets: Wallet[];
  categories: Category[];
  platforms: Platform[];
  budgets: Budget[];
  subscriptions: Subscription[];
  currencies: string[];
  deleted: string[];
  setupCompleted: boolean;
  bookName: string;
  avatar: string | null;
}
export interface Snapshot {
  revision: number;
  generation: number;
  book: Book;
}
export type Draft = Omit<Transaction, 'id' | 'createdAt'> & {
  id?: string;
  createdAt?: number;
  billMethod?: string;
  movement?: Pick<import('./funding').Movement, 'from' | 'to'>;
};
export const emptyBook = (): Book => ({
  transactions: [],
  wallets: [],
  categories: [...DEFAULT_CATEGORIES],
  platforms: [...DEFAULT_PLATFORMS],
  budgets: [],
  subscriptions: [],
  currencies: ['CNY', 'MYR'],
  deleted: [],
  setupCompleted: false,
  bookName: '',
  avatar: null,
});
export class BookError extends Error {}
const text = z.string(),
  id = text.min(1),
  currency = text.regex(/^[A-Z]{3}$/);
const number = z.number().finite(),
  money = number.positive().max(Number.MAX_SAFE_INTEGER / 100);
const date = text.regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => {
  const d = new Date(s + 'T00:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === s;
});
const named = z.object({ id, name: text, color: text });
const timed = z.object({
  id,
  name: text,
  amount: money,
  category: text,
  createdAt: number,
  startDate: date,
  endDate: z.union([date, z.literal('')]),
  note: text,
  notifyEnabled: z.boolean().optional(),
  notifyDaysBefore: number.optional(),
});
const row = z.object({
  id,
  type: z.enum(['income', 'expense', 'transfer']),
  amount: money,
  currency,
  category: text,
  platformId: text,
  walletId: id,
  note: text,
  createdAt: number,
  datetime: text
    .regex(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?Z?)?$/)
    .refine((s) => date.safeParse(s.slice(0, 10)).success),
  fromWalletId: id.optional(),
  toWalletId: id.optional(),
  fromCurrency: currency.optional(),
  toCurrency: currency.optional(),
  fromAmount: money.optional(),
  toAmount: money.optional(),
  walletAmount: money.optional(),
  importId: id.optional(),
  source: z.enum(['ai', 'manual']).optional(),
  aiMeta: z.object({ confidence: number, rawInput: text, corrected: z.boolean() }).optional(),
  location: text.optional(),
  latitude: number.optional(),
  longitude: number.optional(),
});
const schema = z.object({
  transactions: row.array(),
  wallets: named
    .extend({
      currency,
      balance: number,
      type: z.enum(['cash', 'credit', 'savings', 'ewallet']),
      icon: text,
      order: number,
      sortOrder: number.optional(),
      iconId: number.optional(),
      isDefault: z.boolean().optional(),
      creditLimit: number.optional(),
      billingDay: number.optional(),
      dueDay: number.optional(),
      remindDays: number.optional(),
    })
    .array(),
  categories: named.extend({ icon: text, order: number }).array(),
  platforms: named.extend({ icon: text.optional() }).array(),
  budgets: timed.extend({ currency }).array(),
  subscriptions: timed
    .omit({ category: true })
    .extend({ currency, provider: text, icon: text, iconColor: text })
    .array(),
  currencies: currency.array().nonempty(),
  deleted: text.array(),
  setupCompleted: z.boolean(),
  bookName: text,
  avatar: text.nullable(),
});
export function validateBook(input: unknown): Book {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new BookError('账本字段无效 / Invalid data: ' + result.error.issues[0].path.join('.'));
  const b = result.data as Book;
  for (const list of [b.wallets, b.categories, b.platforms, b.transactions, b.budgets, b.subscriptions]) {
    if (new Set(list.map((v: { id: string }) => v.id)).size !== list.length)
      throw new BookError('记录 ID 重复 / Duplicate ID');
  }
  if (b.setupCompleted && !b.wallets.length) throw new BookError('已初始化账本缺少钱包 / Missing wallets');
  if (new Set(b.currencies).size !== b.currencies.length)
    throw new BookError('币种重复 / Duplicate currency');
  for (const item of [...b.budgets, ...b.subscriptions]) {
    if (item.endDate && item.startDate > item.endDate)
      throw new BookError('结束日期早于开始日期 / Invalid date range');
  }
  const wallets = new Map(b.wallets.map((w) => [w.id, w.currency]));
  const imports = new Set<string>();
  for (const t of b.transactions) {
    if (t.importId && imports.has(t.importId))
      throw new BookError('账单已导入，请取消勾选重复记录 / Already imported');
    if (t.importId) imports.add(t.importId);
    if (!wallets.has(t.walletId)) throw new BookError('钱包不存在 / Missing wallet: ' + t.walletId);
    if (
      t.walletAmount !== undefined &&
      (t.type === 'transfer' || (t.currency === wallets.get(t.walletId) && t.walletAmount !== t.amount))
    )
      throw new BookError('钱包金额与交易不符 / Inconsistent wallet amount: ' + t.id);
    if (
      t.type === 'transfer' &&
      (!t.fromAmount ||
        !t.toAmount ||
        t.fromAmount !== t.amount ||
        t.walletId !== t.fromWalletId ||
        !t.toWalletId ||
        t.fromWalletId === t.toWalletId ||
        !t.toCurrency ||
        t.currency !== t.fromCurrency ||
        wallets.get(t.fromWalletId) !== t.fromCurrency ||
        wallets.get(t.toWalletId) !== t.toCurrency)
    )
      throw new BookError('转账缺少有效的两端钱包、币种或金额 / Invalid transfer: ' + t.id);
  }
  return b;
}

const legacyKeys: Record<keyof Book, string> = {
  transactions: keys.TRANSACTIONS,
  wallets: keys.WALLETS,
  categories: keys.CATEGORIES,
  platforms: keys.PLATFORMS,
  budgets: keys.BUDGETS,
  subscriptions: keys.SUBSCRIPTIONS,
  avatar: keys.AVATAR,
  bookName: keys.BOOK_NAME,
  setupCompleted: keys.SETUP_COMPLETED,
  deleted: keys.DELETED_DEFAULT_CATEGORIES,
  currencies: STORAGE_KEYS.CURRENCIES,
};
export function legacyRaw(uid: string) {
  return Object.fromEntries(
    Object.entries(legacyKeys).map(([name, key]) => [
      name,
      localStorage.getItem(name === 'currencies' ? key : getUserDataKey(uid, key)),
    ]),
  );
}
function migrate(uid: string) {
  const b = emptyBook();
  for (const [key, raw] of Object.entries(legacyRaw(uid))) {
    if (raw === null) continue;
    try {
      Object.assign(b, { [key]: JSON.parse(raw) });
    } catch {
      throw new BookError('旧账本无法解析 / Cannot read: ' + key);
    }
  }
  if (Array.isArray(b.wallets))
    b.wallets = b.wallets.map((w, i) => ({
      ...w,
      type: w.type ?? 'cash',
      order: w.order ?? i,
      icon: w.icon ?? '💵',
    }));
  if (Array.isArray(b.budgets))
    b.budgets = b.budgets.map((v) => ({ ...v, currency: v.currency ?? b.currencies[0] }));
  const valid = validateBook(b);
  if (valid.wallets.length) valid.setupCompleted = true;
  for (const cat of DEFAULT_CATEGORIES) {
    if (!valid.deleted.includes(cat.id) && !valid.categories.some((c) => c.id === cat.id))
      valid.categories.push(cat);
  }
  return valid;
}

interface Database extends DBSchema {
  books: { key: string; value: Snapshot };
  rollback: { key: string; value: Book };
}
let connection: Promise<IDBPDatabase<Database>> | undefined;
function open() {
  return (connection ??= openDB<Database>('unitally-books', 1, {
    upgrade(db) {
      db.createObjectStore('books');
      db.createObjectStore('rollback');
    },
    terminated() {
      connection = undefined;
    },
    blocking() {
      const old = connection;
      connection = undefined;
      void old?.then((db) => db.close());
    },
  }).catch((error) => {
    connection = undefined;
    throw error;
  }));
}
export type Change = (book: Book) => void;
export type Mode = 'edit' | 'append' | 'replace' | 'undo';
// The read and the write MUST share the same transaction. No fetch or UI waits inside it.
export async function commitBook(
  uid: string,
  expected: Snapshot | null,
  change?: Change,
  mode: Mode = 'edit',
): Promise<Snapshot> {
  const db = await open();
  const tx = db.transaction(['books', 'rollback'], 'readwrite', { durability: 'strict' });
  try {
    const books = tx.objectStore('books');
    const current = await books.get(uid);
    if (!current && (expected || localStorage.getItem('unitally-migrated:' + uid)))
      throw new BookError('未找到迁移后的账本，请从备份恢复 / Migrated data unavailable');
    if (current && (!Number.isSafeInteger(current.revision) || !Number.isSafeInteger(current.generation)))
      throw new BookError('账本版本损坏 / Invalid version');
    let book = current ? validateBook(current.book) : migrate(uid);
    const revision = current?.revision ?? 0;
    const generation = current?.generation ?? 0;
    if (change) {
      if (
        !expected ||
        expected.generation !== generation ||
        (mode !== 'append' && expected.revision !== revision)
      )
        throw new BookError('账本已更新，本次未写入，请核对后重试 / Book changed. Review and retry.');
      if (mode === 'replace' || mode === 'undo') {
        const recovery = tx.objectStore('rollback');
        const previous = mode === 'undo' ? await recovery.get(uid) : null;
        if (mode === 'undo' && !previous) throw new BookError('尚无恢复点 / No restore point');
        await recovery.put(book, uid);
        if (previous) book = validateBook(previous);
      }
      change(book);
      book = validateBook(book);
    }
    const next = {
      revision: revision + (change ? 1 : 0),
      generation: generation + (mode === 'replace' || mode === 'undo' ? 1 : 0),
      book,
    };
    if (!current || change) await books.put(next, uid);
    await tx.done;
    if (!current) {
      try {
        localStorage.setItem('unitally-migrated:' + uid, '1');
      } catch {
        /* IndexedDB is authoritative */
      }
    }
    return next;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* already aborted */
    }
    await tx.done.catch(() => undefined);
    throw error;
  }
}
// Emergency recovery only creates a missing current book. Never overwrite a live database.
export async function createFromBackup(uid: string, data: Book) {
  const db = await open();
  const tx = db.transaction('books', 'readwrite', { durability: 'strict' });
  try {
    await tx.store.add({ book: validateBook(data), revision: 1, generation: Date.now() }, uid);
    await tx.done;
  } catch (err) {
    try {
      tx.abort();
    } catch {
      /* already closed */
    }
    await tx.done.catch(() => undefined);
    throw err;
  }
  try {
    localStorage.setItem('unitally-migrated:' + uid, '1');
  } catch {
    /* legacy data remains untouched */
  }
}
export async function rawRecovery(uid: string) {
  const db = await open().catch(() => null);
  return {
    legacy: legacyRaw(uid),
    current: await db?.get('books', uid),
    previous: await db?.get('rollback', uid),
  };
}
export async function previousBook(uid: string) {
  return (await open()).get('rollback', uid);
}
export function makeId() {
  return crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
}
export function appendRows(b: Book, drafts: Draft[]) {
  if (!drafts.length) throw new BookError('没有可导入记录 / No rows');
  installBillCategories(b, drafts);
  const rows = drafts.map((t) => ({ ...t, id: t.id ?? makeId(), createdAt: t.createdAt ?? Date.now() }));
  b.transactions = [...rows, ...b.transactions];
}
export function serializeBackup(b: Book) {
  return JSON.stringify(
    { format: 'UniTally', version: 1, exportedAt: new Date().toISOString(), book: validateBook(b) },
    null,
    2,
  );
}
export function parseBackup(raw: string) {
  const data = JSON.parse(raw);
  if (data?.format !== 'UniTally' || data.version !== 1)
    throw new BookError('不支持的备份版本 / Unsupported backup version');
  return validateBook(data.book);
}
export function download(text: string, name: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  const release = URL.revokeObjectURL.bind(URL, url);
  setTimeout(release, 1000);
}
