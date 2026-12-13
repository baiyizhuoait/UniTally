import 'fake-indexeddb/auto';
import { it, expect, beforeEach, vi } from 'vitest';
import {
  appendRows,
  commitBook,
  createFromBackup,
  emptyBook,
  legacyRaw,
  makeId,
  parseBackup,
  previousBook,
  serializeBackup,
  validateBook,
  type Draft,
} from '@/lib/ledger';
import { fromCsv, toCsv } from '@/lib/transactionCsv';
import { walletBalance, valuation } from '@/lib/accounting';
import type { Wallet } from '@/types';

const wallet: Wallet = {
  id: 'w',
  name: '钱包',
  order: 0,
  icon: '💵',
  currency: 'CNY',
  type: 'cash',
  color: '#222222',
  balance: 5000,
};
const expense: Draft = {
  walletId: 'w',
  type: 'expense',
  amount: 9.9,
  currency: 'CNY',
  category: 'food',
  platformId: 'cash',
  datetime: '2026-04-01T12:00',
  note: '面条,"午饭"\n加蛋',
};
const transfer: Draft = {
  ...expense,
  type: 'transfer',
  category: 'transfer',
  amount: 50,
  fromAmount: 50,
  toAmount: 30,
  fromWalletId: 'w',
  toWalletId: 'b',
  fromCurrency: 'CNY',
  toCurrency: 'MYR',
};
let uid: string;
beforeEach(() => {
  uid = makeId();
  localStorage.clear();
  localStorage.setItem(
    'mcb_' + uid + '_wallets',
    JSON.stringify([wallet, { ...wallet, id: 'b', balance: 0, currency: 'MYR' }]),
  );
  localStorage.setItem(
    'mcb_' + uid + '_transactions',
    JSON.stringify([{ ...expense, id: 'original', createdAt: 1 }]),
  );
  localStorage.setItem('mcb_' + uid + '_setup_completed', 'true');
});
it('imports once, leaves the legacy copy intact and isolates users', async () => {
  const before = legacyRaw(uid);
  const initial = await commitBook(uid, null);
  await commitBook(uid, initial, (b) => appendRows(b, [expense]), 'append');
  expect(legacyRaw(uid)).toEqual(before);
  expect((await commitBook(uid, null)).book.transactions).toHaveLength(2);
  expect((await commitBook(makeId(), null)).book.transactions).toHaveLength(0);
});
it('rejects stale destructive edits and late appends from before a reset', async () => {
  const first = await commitBook(uid, null);
  const next = await commitBook(uid, first, (b) => appendRows(b, [expense]), 'append');
  await expect(
    commitBook(
      uid,
      first,
      (b) => {
        b.transactions = [];
      },
      'replace',
    ),
  ).rejects.toThrow();
  const cleared = await commitBook(
    uid,
    next,
    (b) => {
      b.transactions = [];
    },
    'replace',
  );
  await expect(commitBook(uid, next, (b) => appendRows(b, [expense]), 'append')).rejects.toThrow();
  expect((await commitBook(uid, null)).book.transactions).toHaveLength(0);
  expect((await commitBook(uid, cleared, () => {}, 'undo')).book).toEqual(next.book);
});
it('bad row aborts the entire batch including changes to recovery point', async () => {
  const initial = await commitBook(uid, null);
  await expect(
    commitBook(uid, initial, (b) => appendRows(b, [expense, { ...expense, amount: 0 }]), 'replace'),
  ).rejects.toThrow();
  expect(await previousBook(uid)).toBeUndefined();
  expect(await commitBook(uid, null)).toEqual(initial);
});
it('same provider order can only be committed once across tabs', async () => {
  const initial = await commitBook(uid, null);
  const imported = { ...expense, importId: 'wechat:A01' };
  const outcomes = await Promise.allSettled(
    [1, 2].map(() => commitBook(uid, initial, (b) => appendRows(b, [imported]), 'append')),
  );
  expect(outcomes.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  expect((await commitBook(uid, null)).book.transactions).toHaveLength(2);
});
it('backup preserves balances, omitted credentials, metadata and custom structures', async () => {
  const { book } = await commitBook(uid, null);
  appendRows(book, [transfer, { ...expense, currency: 'MYR', walletAmount: 17.5 }]);
  book.budgets.push({
    id: 'food',
    name: 'Lunch',
    amount: 300,
    category: 'food',
    currency: 'MYR',
    startDate: '2026-02-01',
    endDate: '2026-02-28',
    note: '',
    createdAt: 1,
  });
  book.subscriptions.push({
    id: 's',
    name: 'monthly',
    amount: 15,
    provider: 'music',
    currency: 'USD',
    icon: 'a',
    iconColor: 'red',
    startDate: '2026-02-01',
    endDate: '2026-02-28',
    note: '',
    createdAt: 2,
  });
  book.categories.push({ id: 'unique', name: '自定义', order: 99, color: 'green', icon: 'x' });
  const json = serializeBackup({ ...book, ...{ apiKey: 'DO_NOT_EXPORT' } });
  expect(json).not.toContain('DO_NOT_EXPORT');
  const restored = parseBackup(json);
  expect(restored).toEqual(book);
  expect(restored.wallets.map((w) => walletBalance(w, restored.transactions))).toEqual([4922.6, 30]);
  expect(() => parseBackup(json.replace('"version": 1', '"version": 999'))).toThrow();
});
it('rejects invalid dates, orphan wallets, duplicates and incomplete transfers', async () => {
  const { book } = await commitBook(uid, null);
  for (const bad of [
    { ...expense, datetime: '2026-02-31T12:00' },
    { ...expense, walletId: 'missing' },
    { ...expense, id: 'original' },
    { ...transfer, toAmount: undefined },
    { ...transfer, toCurrency: 'CNY' },
    { ...expense, amount: Infinity },
    { ...expense, walletAmount: 10000 },
  ]) {
    const copy = structuredClone(book);
    appendRows(copy, [bad]);
    expect(() => validateBook(copy)).toThrow();
  }
});
it('CSV preserves multiline text and rejects old transfer rows without destination', async () => {
  const { book } = await commitBook(uid, null);
  appendRows(book, [transfer]);
  const csv = toCsv(book.transactions, book);
  const rows = fromCsv(csv, book);
  expect(rows[0]).toMatchObject(transfer);
  expect(rows[1].note).toBe(expense.note);
  expect(() =>
    fromCsv('datetime,type,amount,currency,walletId\n2026-06-01T12:00,transfer,1,CNY,w', book),
  ).toThrow();
});
it('emergency restore creates only missing books, never overwrites a current one', async () => {
  localStorage.setItem('unitally-migrated:' + uid, '1');
  await expect(commitBook(uid, null)).rejects.toThrow();
  await createFromBackup(uid, { ...emptyBook(), bookName: 'recovered' });
  await expect(createFromBackup(uid, emptyBook())).rejects.toThrow();
  expect((await commitBook(uid, null)).book.bookName).toBe('recovered');
});
it('missing quotes cannot silently produce a 1:1 valuation', () => {
  expect(valuation(25, 'XXX', 'CNY')).toBeNaN();
});
it('a single commit imports 1000 rows and all survive reload', async () => {
  const initial = await commitBook(uid, null);
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...expense, importId: 'row' + i }));
  const next = await commitBook(uid, initial, (b) => appendRows(b, rows), 'append');
  expect(next.revision).toBe(initial.revision + 1);
  expect((await commitBook(uid, null)).book.transactions).toHaveLength(1001);
});

it('storage failure during replacement rolls back both stores', async () => {
  const first = await commitBook(uid, null);
  const before = await commitBook(
    uid,
    first,
    (b) => {
      b.bookName = 'second';
    },
    'replace',
  );
  const put = IDBObjectStore.prototype.put;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (this.name === 'books') throw new DOMException('No space', 'QuotaExceededError');
    return put.call(this, value, key);
  });
  try {
    await expect(
      commitBook(
        uid,
        before,
        (b) => {
          b.transactions = [];
        },
        'replace',
      ),
    ).rejects.toMatchObject({ name: 'QuotaExceededError' });
  } finally {
    spy.mockRestore();
  }
  expect(await commitBook(uid, null)).toEqual(before);
  expect(await previousBook(uid)).toEqual(first.book);
});
it('an existing legacy wallet does not trigger a second setup when the flag is absent', async () => {
  localStorage.removeItem('mcb_' + uid + '_setup_completed');
  const { book } = await commitBook(uid, null);
  expect(book.setupCompleted).toBe(true);
  expect(book.wallets).toHaveLength(2);
});
