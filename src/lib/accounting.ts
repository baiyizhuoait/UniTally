import type { Transaction, Budget, Wallet } from '@/types';
import { getHistoricalRate, getLatestCachedRate } from './exchangeRates';
export function converted(t: Transaction, to: string) {
  return t.currency === to ? t.amount : t.amount * getHistoricalRate(t.currency, to, t.datetime.slice(0, 10));
}
export function walletBalance(w: Wallet, rows: Transaction[]) {
  let balance = w.balance;
  for (const t of rows) {
    if (t.type === 'transfer') {
      if (t.fromWalletId === w.id) balance -= t.fromAmount;
      if (t.toWalletId === w.id) balance += t.toAmount;
    } else if (t.walletId === w.id) {
      balance += (t.type === 'income' ? 1 : -1) * (t.walletAmount ?? converted(t, w.currency));
    }
  }
  return Number(balance.toFixed(8));
}
export function valuation(amount: number, from: string, to: string) {
  if (!amount && amount === 0) return 0;
  return amount * getLatestCachedRate(from, to);
}
export function budgetProgress(b: Budget, rows: Transaction[], primary: string) {
  const currency = b.currency || primary;
  let total = 0;
  for (const t of rows) {
    if (t.type !== 'expense' || (b.category !== 'all_expenses' && t.category !== b.category)) continue;
    const date = t.datetime.slice(0, 10);
    if (date >= b.startDate && date <= (b.endDate || b.startDate)) total += converted(t, currency);
  }
  const spent = Number(total.toFixed(2));
  return {
    currency,
    spent,
    isOverBudget: spent > b.amount,
    percentage: Number.isFinite(spent) ? Math.min(100, (spent / b.amount) * 100) : 0,
  };
}
export const displayMoney = (n: number) => (Number.isFinite(n) ? n.toFixed(2) : '—');
