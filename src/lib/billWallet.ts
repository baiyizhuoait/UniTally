import type { Wallet } from '@/types';
import type { Book, Draft } from './ledger';
import { BookError, makeId } from './ledger';

import { channels, funding, type Account, type Channel } from './funding';
export type BillWallet = Channel;
const styles = {
  wechat: { name: '微信支付', icon: '💬', color: '#059669' },
  tng: { name: 'TNG eWallet', icon: '📱', color: '#2563eb' },
  alipay: { name: '支付宝', icon: '🅰️', color: '#1677ff' },
};
export function walletSource(source: string | undefined): BillWallet | undefined {
  return source === 'wechat' || source === 'tng' || source === 'alipay' ? source : undefined;
}
const clean = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s'’‘_\-()*·•]/g, '')
    .replace(/(myr|cny|人民币|马币|rm)$/, '');
export function destinationFor(spec: Account, wallets: Wallet[]) {
  const names = new Set(spec.aliases.map(clean));
  const matches = wallets.filter(
    (w) =>
      w.currency === spec.currency &&
      (w.type === 'credit') === (spec.type === 'credit') &&
      names.has(clean(w.name)),
  );
  const current = matches.find((w) => w.name === spec.name) ?? matches[0];
  return {
    name: current?.name ?? spec.name,
    currency: spec.currency,
    current,
    ambiguous: matches.length > 1,
  };
}
export function billDestination(key: BillWallet, wallets: Wallet[]) {
  return destinationFor(channels[key], wallets);
}
export function routeBill(book: Book, key: BillWallet, rows: Draft[], opening = 0): Draft[] {
  const spec = channels[key],
    style = styles[key];
  const get = (account: Account) => {
    const found = destinationFor(account, book.wallets);
    if (found.ambiguous) throw new BookError('存在多个同名钱包，请指定账户 / Select a wallet');
    if (found.current) return found.current;
    const wallet: Wallet = {
      id: makeId(),
      name: account.name,
      currency: spec.currency,
      balance: key === 'tng' ? opening : 0,
      order: book.wallets.length,
      type: account.type,
      icon: account.type === 'ewallet' ? style.icon : '🏦',
      color: account.type === 'ewallet' ? style.color : '#475569',
    };
    book.wallets.push(wallet);
    return wallet;
  };
  if (!book.currencies.includes(spec.currency)) book.currencies.push(spec.currency);
  let platform = book.platforms.find((p) => p.name === style.name);
  if (!platform) {
    platform = { id: makeId(), ...style };
    book.platforms.push(platform);
  }
  const platformId = platform.id;
  return rows.map(({ billMethod, movement, ...r }) => {
    if (r.currency !== spec.currency) throw new BookError('账单与账户币种不匹配 / Wallet currency mismatch');
    if (movement) {
      if (
        r.type !== 'transfer' ||
        key === 'tng' ||
        movement.from.currency !== r.currency ||
        movement.to.currency !== r.currency
      )
        throw new BookError('内部划转信息不完整');
      const from = get(movement.from),
        to = get(movement.to);
      if (from.id === to.id) throw new BookError('转出与转入账户相同');
      return {
        ...r,
        platformId,
        walletId: from.id,
        fromWalletId: from.id,
        toWalletId: to.id,
        fromCurrency: r.currency,
        toCurrency: r.currency,
        fromAmount: r.amount,
        toAmount: r.amount,
        category: 'transfer',
      };
    }
    const source = funding(key, billMethod);
    if (!source && !r.walletId) throw new BookError('扣款账户不明，未写入 / Unknown payment account');
    const target = r.walletId ? book.wallets.find((w) => w.id === r.walletId) : get(source!);
    if (r.type === 'transfer' || target?.currency !== r.currency)
      throw new BookError('账单与账户币种不匹配 / Wallet currency mismatch');
    return { ...r, walletId: target.id, platformId, walletAmount: undefined };
  });
}
