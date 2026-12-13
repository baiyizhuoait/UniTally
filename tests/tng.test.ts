import { expect, it } from 'vitest';
import { parseTngPages, type Cell } from '@/lib/tngBill';
import { routeBill, billDestination } from '@/lib/billWallet';
import { emptyBook, appendRows, parseBackup, serializeBackup, type Draft } from '@/lib/ledger';
import { markDuplicates, orderKey, isProvisional } from '@/lib/billImport';
const header: Cell[] = [
  [10, 5, 'TNG WALLET TRANSACTION HISTORY'],
  [650, 10, 'Amount (RM)'],
  [752, 10, 'Wallet Balance'],
];
const line = (
  y: number,
  date: string,
  kind: string,
  name: string,
  amount: string,
  balance: string,
  status = 'Success',
): Cell[] => [
  [20, y, date],
  [80, y, status],
  [140, y, kind],
  [230, y, 'REF0000' + y],
  [295, y, name],
  [660, y, 'RM' + amount],
  [760, y, 'RM' + balance],
];
it('PDF 只取截止日起的马币交易，复用微信商户，保留余额和退款方向', () => {
  const rows = parseTngPages([
    [
      ...header,
      ...line(30, '31/12/2024', 'Payment', 'shop', '5.00', '10.00'),
      ...line(100, '1/1/2025', 'DuitNow QR', 'Kaa Heong Taste', '4.00', '6.00'),
    ],
    [...line(175, '2/1/2025', 'Refund', 'refund', '4.00', '10.00')],
  ]).rows;
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    category: 'food',
    currency: 'MYR',
    amount: 4,
    type: 'expense',
    statementBalance: 6,
  });
  expect(rows[1]).toMatchObject({ type: 'income', category: 'refund', statementPage: 2 });
});
it('拒绝余额断档、重复单号与未知类型', () => {
  const a = line(60, '1/1/2026', 'Payment', 'Test', '2.00', '10.00');
  expect(() =>
    parseTngPages([[...header, ...a, ...line(110, '2/1/2026', 'Payment', 'Test', '2.00', '11.00')]]),
  ).toThrow('BALANCE');
  expect(() => parseTngPages([[...header, ...a], [...a]])).toThrow('REPEAT');
  expect(() =>
    parseTngPages([[...header, ...line(60, '1/1/2026', 'unknown', 'Test', '2.00', '10.00')]]),
  ).toThrow('ROW');
});
it('同日同额不同单号可分批录入，原扣款与冲正均单列', () => {
  const rows = parseTngPages([
    [
      ...header,
      ...line(50, '1/2/2026', 'CARDISSUANCE_PAYMENT', 'A', '2.00', '10.00', 'Reversed'),
      ...line(100, '1/2/2026', 'CARDISSUANCE_VOID', 'A', '2.00', '12.00'),
      ...line(160, '1/2/2026', 'Payment', 'A', '2.00', '10.00'),
    ],
  ]).rows;
  expect(rows.map(isProvisional)).toEqual([true, true, false]);
  expect(
    markDuplicates(rows, [{ ...rows[0], currency: 'MYR', importId: orderKey(rows[0]) }]).map(
      (r) => r.suspiciousDup,
    ),
  ).toEqual([true, false, false]);
});
it('双钱包不借用默认现金，不串币，不覆盖已有余额，备份恢复不丢路由', () => {
  const book = emptyBook();
  book.currencies = ['CNY'];
  const draft: Draft = {
    datetime: '2026-02-01T00:00',
    currency: 'CNY',
    type: 'expense',
    amount: 12,
    category: 'food',
    platformId: '',
    walletId: '',
    note: '',
  };
  appendRows(book, routeBill(book, 'wechat', [draft]));
  const tng = { ...draft, currency: 'MYR' };
  appendRows(book, routeBill(book, 'tng', [tng]));
  book.wallets[1].balance = 98;
  book.wallets[1].name = 'Touch ‘n Go';
  appendRows(book, routeBill(book, 'tng', [tng]));
  expect(billDestination('tng', book.wallets).current?.balance).toBe(98);
  expect(book.currencies).toEqual(['CNY', 'MYR']);
  expect(() => routeBill(book, 'tng', [draft])).toThrow();
  expect(() => routeBill(book, 'tng', [{ ...tng, walletId: book.wallets[0].id }])).toThrow();
  const restored = parseBackup(serializeBackup(book));
  expect(restored.wallets).toHaveLength(2);
  for (const t of restored.transactions)
    expect(restored.wallets.find((w) => w.id === t.walletId)?.currency).toEqual(t.currency);
});

it('用 TNG 期初余额建新钱包，重复追加不重置原余额', () => {
  const result = parseTngPages([
    [
      ...header,
      ...line(55, '1/1/2026', 'Receive from Wallet', 'A', '10.00', '17.30'),
      ...line(100, '1/1/2026', 'Payment', 'shop', '3.10', '14.20'),
    ],
  ]);
  expect(result.balances).toEqual({ opening: 7.3, closing: 14.2 });
  const book = emptyBook();
  const drafts: Draft[] = result.rows.map((r) => ({
    datetime: r.datetime,
    type: r.type,
    currency: 'MYR',
    amount: r.amount,
    category: 'other',
    walletId: '',
    platformId: '',
    note: '',
  }));
  appendRows(book, routeBill(book, 'tng', drafts, result.balances.opening));
  expect(book.wallets[0].balance).toBe(7.3);
  routeBill(book, 'tng', drafts, 999);
  expect(book.wallets[0].balance).toBe(7.3);
});
