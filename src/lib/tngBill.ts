import type { BillRow, ParsedBill } from './billImport';
import { wechatCategory } from './wechatBill';

export type Cell = [number, number, string];
const credits = new Set([
  'ReceivefromWallet',
  'DUITNOW_RECEIVEFROM',
  'CARDISSUANCE_VOID',
  'Cashback',
  'Refund',
  'Reload',
]);
const debits = new Set([
  'Payment',
  'DuitNowQR',
  'DuitNowQRTNGD',
  'TransfertoWallet',
  'CARDISSUANCE_PAYMENT',
  'DUITNOW_TRANSFERTO',
  'Non-transferableBalanceConversion',
]);
const special: Record<string, [string, string]> = {
  Reload: ['topup', '钱包充值，资金来源另核'],
  Cashback: ['cashback', '消费返现'],
  Refund: ['refund', '商户退款'],
  NontransferableBalanceConversion: ['fee', '余额转换手续费'],
};
const local: [RegExp, string, string][] = [
  [/^AGSTMARKETING$/, 'food', '同名微信商户有餐饮商品'],
  [/^CLEANPROEXPRESS/, 'laundry', '自助洗衣'],
  [/^TUNETALK/, 'telecom', '移动通信'],
  [/^GOLDENSCREENCINEMAS/, 'entertainment', '电影院'],
  [
    /^(MISHUITANGHEALTHYDRINKS|HEXTARLUCKIN|COTTI$|BOOSTJUICE|STARBUCKS|BERJAYASTARBUCKS|CBTL|COFFEEBEAN)/,
    'drink',
    '咖啡或饮品',
  ],
  [
    /^(BREADTALKCAFE|KLUANGSTATION|MADPLATE|TUNGTUNGKAFE|MCDKOTA|PEGACORNRESTAURANTS|TOUSLESJOURS|SONGFA|NALANLITTLEINDIA|COCOLATO)/,
    'food',
    '餐饮及甜品',
  ],
  [
    /^(SITRUS$|MYNEWS$|KKSUPERMART|ECONSAVE|FAIRPRICE|LOTUSS|FPAEON|MINGGUISDNBHD|WATSONS)/,
    'grocery',
    '日用零售',
  ],
  [/^(MATE70|MRDIY|MUJI|TAOBAO|BERYLS)/, 'shopping', '商品零售'],
  [/^UNIQLO/, 'clothing', '服饰品牌'],
  [/^(BUSMRT|UMSGUANGZHOUMETRO|EXPRESSRAILLINK)/, 'transport', '公共交通'],
  [/^(SPOTIFY|GOOGLEGOOGLEONE)/, 'digital', '数字服务'],
  [/^SENZESTUDIO/, 'personal_care', '美发护理'],
  [/^SYAMSINTERNATIONALLOGISTICS/, 'delivery', '物流服务'],
];
export function tngCategory(
  kind: string,
  merchant: string,
  status: string,
  amount: number,
): [string, string] {
  if (status === 'Reversed' || kind === 'CARDISSUANCE_VOID')
    return ['reversal', '撤销扣款及冲正，保留两边流水'];
  const fixed = special[kind.replace('-', '')];
  if (fixed) return fixed;
  if (/Wallet|DUITNOW_/.test(kind)) {
    if (
      amount <= 100 &&
      /^[a-z]{2,}(?: [a-z]{2,}){1,4}$/i.test(merchant) &&
      !/\b(SDN|BHD|SHOP|STORE|FOOD|TRADING|ENTERPRISE)\b/i.test(merchant)
    )
      return ['fare_share', '小额个人全名转账，按约定推定'];
    return ['', '个人转账，需核对用途'];
  }
  const label = merchant.replace(/^Payment\s*-\s*/i, '');
  const m = label
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  for (const [pattern, cat, reason] of local) if (pattern.test(m)) return [cat, reason];
  // Reuse store aliases, never infer a personal transfer from a QR merchant.
  const result = wechatCategory('商户消费', label, '', 'expense', '支付成功', amount);
  return [result.category ?? '', result.reason];
}
function cents(value: string) {
  if (!/^RM(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(value)) throw new Error('TNG_AMOUNT');
  const n = Number(value.slice(2).replace(/[,.]/g, ''));
  if (!Number.isSafeInteger(n)) throw new Error('TNG_AMOUNT');
  return n;
}
export function parseTngPages(pages: Cell[][], since = '2025-01-01'): ParsedBill {
  const headings = pages[0]?.map((c) => c[2]).join(' ') ?? '';
  if (
    !headings.includes('TNG WALLET TRANSACTION HISTORY') ||
    !headings.includes('Amount (RM)') ||
    !headings.includes('Wallet Balance')
  )
    throw new Error('TNG_HEADER');
  const rows: BillRow[] = [];
  const seen = new Set<string>();
  let skipped = 0,
    previousDay = '',
    running: number | undefined,
    lastBalance = 0;
  const datePattern = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
  for (const [pageIndex, page] of pages.entries()) {
    const dates = page.filter(([x, , s]) => x < 50 && datePattern.test(s)).sort((a, b) => a[1] - b[1]);
    if (!dates.length || dates.length !== page.filter(([x, , s]) => x >= 730 && s.startsWith('RM')).length)
      throw new Error('TNG_LAYOUT');
    for (const [idx, [, y, raw]] of dates.entries()) {
      const end = dates[idx + 1]?.[1] ?? 550;
      const parts = page
        .filter(([, top]) => top >= y - 0.5 && top < end - 0.5)
        .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      const field = (min: number, max: number, sep = '') =>
        parts
          .filter(([x]) => x >= min && x < max)
          .map((c) => c[2])
          .join(sep)
          .trim();
      const [, d, m, yyyy] = datePattern.exec(raw)!;
      const day = [yyyy, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
      const dt = new Date(day + 'T00:00:00Z');
      if (!Number.isFinite(+dt) || dt.toISOString().slice(0, 10) !== day || day < previousDay)
        throw new Error('TNG_DATE');
      const status = field(70, 130);
      // PDF.js may concatenate the first digits of the reference onto the type.
      const kindText = field(130, 225).replace(/\s/g, '');
      const kind = kindText.replace(/\d+$/, '');
      const txId = (kindText.slice(kind.length) + field(225, 290)).replace(/\s/g, '');
      const money = cents(field(625, 730)),
        balance = cents(field(730, 850));
      if (
        !money ||
        txId.length < 8 ||
        (!credits.has(kind) && !debits.has(kind)) ||
        (status !== 'Success' && !(status === 'Reversed' && kind === 'CARDISSUANCE_PAYMENT'))
      )
        throw new Error('TNG_ROW');
      const type = credits.has(kind) ? 'income' : 'expense';
      const delta = type === 'income' ? money : -money;
      // Same-day cashback and conversion fees may be printed out of posting order.
      if (day !== previousDay && running !== undefined && running !== lastBalance)
        throw new Error('TNG_BALANCE');
      running = (running ?? balance - delta) + delta;
      lastBalance = balance;
      previousDay = day;
      if (day < since) {
        skipped++;
        continue;
      }
      let merchant = field(290, 455, ' ').replace(/\s+/g, ' ');
      if (kind === 'Cashback') merchant = 'TNG Cashback';
      const [category, reason] = tngCategory(kind, merchant, status, money / 100);
      if (seen.has(txId)) throw new Error('TNG_REPEAT');
      seen.add(txId);
      rows.push({
        id: 'tn_' + (rows.length + 1),
        source: 'tng',
        type,
        amount: money / 100,
        currency: 'MYR',
        txId,
        datetime: day + 'T00:00',
        merchant,
        kind,
        status,
        payMethod: 'TNG eWallet',
        category,
        reason,
        item: '',
        note: '',
        catSource: category ? 'rule' : 'none',
        confidence: category ? 0.9 : 0,
        suspiciousDup: false,
        statementPage: pageIndex + 1,
        statementBalance: balance / 100,
      });
    }
  }
  if (running !== lastBalance) throw new Error('TNG_BALANCE');
  // A day's rows can be printed out of order. Subtract the full retained net from the last balance.
  const net = rows.reduce(
    (total, r) => total + (r.type === 'income' ? 1 : -1) * Math.round(r.amount * 100),
    0,
  );
  const balances = rows.length
    ? { opening: (lastBalance - net) / 100, closing: lastBalance / 100 }
    : undefined;
  return { rows, source: 'tng', warnings: [], skipped, balances };
}
