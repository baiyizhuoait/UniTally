import { parseCsvText } from './billImport';
import { BookError, type Book, type Draft } from './ledger';
import type { Transaction } from '@/types';
const fields = [
  'id',
  'datetime',
  'type',
  'amount',
  'currency',
  'category',
  'walletId',
  'platformId',
  'note',
  'createdAt',
  'fromWalletId',
  'toWalletId',
  'fromAmount',
  'toAmount',
  'fromCurrency',
  'toCurrency',
  'walletAmount',
  'importId',
  'location',
  'latitude',
  'longitude',
  'source',
] as const;
function quote(v: unknown) {
  return '"' + String(v ?? '').replace(/"/g, '""') + '"';
}
export function toCsv(rows: Transaction[], book: Book) {
  return (
    '\uFEFF' +
    [
      [...fields, 'walletName', 'platformName'].join(','),
      ...rows.map((t) =>
        [
          ...fields.map((k) => t[k]),
          book.wallets.find((w) => w.id === t.walletId)?.name,
          book.platforms.find((p) => p.id === t.platformId)?.name,
        ]
          .map(quote)
          .join(','),
      ),
    ].join('\r\n')
  );
}
export function fromCsv(text: string, book: Book): Draft[] {
  const [header, ...rows] = parseCsvText(text.replace(/^\uFEFF/, ''));
  const names = header?.map((s) => s.trim());
  if (
    !rows.length ||
    !['datetime', 'type', 'amount', 'currency', 'walletId'].every((n) => names.includes(n)) ||
    new Set(names).size !== names.length
  )
    throw new BookError('CSV 表头无效或无交易 / Invalid or empty CSV');
  return rows.map((cells, i) => {
    const v = (name: string) => cells[names.indexOf(name)] ?? '';
    const num = (name: string) => (v(name).trim() ? Number(v(name)) : undefined);
    const type = v('type');
    const walletId = v('walletId');
    if (
      cells.length !== names.length ||
      !book.wallets.some((w) => w.id === walletId) ||
      !(type === 'expense' || type === 'income' || type === 'transfer') ||
      !num('amount')
    )
      throw new BookError('请核对钱包、金额和列数 / Invalid CSV row ' + (i + 2));
    if (
      type === 'transfer' &&
      (!v('fromWalletId') ||
        !v('toWalletId') ||
        !num('fromAmount') ||
        !num('toAmount') ||
        !v('fromCurrency') ||
        !v('toCurrency'))
    )
      throw new BookError('转账缺失两端信息，未导入 / Incomplete transfer row ' + (i + 2));
    const cat = v('category');
    return {
      id: v('id') || undefined,
      createdAt: num('createdAt'),
      type,
      amount: num('amount'),
      currency: v('currency'),
      datetime: v('datetime'),
      walletId,
      category: book.categories.find((c) => c.id === cat || c.name === cat)?.id || cat || 'other',
      platformId: v('platformId'),
      note: v('note'),
      fromWalletId: v('fromWalletId') || undefined,
      toWalletId: v('toWalletId') || undefined,
      fromAmount: num('fromAmount'),
      toAmount: num('toAmount'),
      fromCurrency: v('fromCurrency') || undefined,
      toCurrency: v('toCurrency') || undefined,
      walletAmount: num('walletAmount'),
      importId: v('importId') || undefined,
      latitude: num('latitude'),
      longitude: num('longitude'),
      location: v('location'),
      source: v('source') === 'ai' ? 'ai' : 'manual',
    };
  });
}
