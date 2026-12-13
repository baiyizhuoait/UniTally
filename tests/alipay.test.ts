import { it, expect } from 'vitest';
import { parseBillGrid, markDuplicates, orderKey } from '@/lib/billImport';
import { funding } from '@/lib/funding';
import { routeBill } from '@/lib/billWallet';
import { appendRows, emptyBook, parseBackup, serializeBackup, type Draft } from '@/lib/ledger';
import { walletBalance } from '@/lib/accounting';

const header = [
  '交易时间',
  '交易分类',
  '交易对方',
  '商品说明',
  '收/支',
  '金额',
  '收/付款方式',
  '交易状态',
  '交易订单号',
];
const row = (
  id: string,
  m: string,
  method: string,
  kind = '数码电器',
  direction = '支出',
  status = '交易成功',
  item = '商品',
) => ['2026-10-01 12:30:40', kind, m, item, direction, '35.61', method, status, id];
const payment = (method: string): Draft => ({
  datetime: '2026-10-01T12:30',
  type: 'expense',
  amount: 35.61,
  currency: 'CNY',
  category: 'food',
  platformId: '',
  walletId: '',
  billMethod: method,
  note: '',
});
const card = '中国银行储蓄卡(1234)';
it('跨平台同银行同尾号只使用一个账户，保留支付渠道，立减券不产生第二笔', () => {
  const b = emptyBook();
  appendRows(b, routeBill(b, 'alipay', [payment(card + '&出境笔笔减&红包')]));
  b.wallets[0].balance = 100;
  appendRows(b, routeBill(b, 'wechat', [payment('中国银行借记卡（1234）')]));
  const book = parseBackup(serializeBackup(b));
  expect(book.wallets).toHaveLength(1);
  expect(book.wallets[0].type).toBe('savings');
  expect(walletBalance(book.wallets[0], book.transactions)).toBeCloseTo(28.78);
  expect(book.transactions[0].platformId).not.toBe(book.transactions[1].platformId);
  expect(book.transactions[0]).not.toHaveProperty('billMethod');
});
it('卡号、银行、信用类型和余额产品分开处理，别名按同币种复用', () => {
  const b = emptyBook();
  b.wallets.push({
    name: '中行 1234',
    id: 'first',
    currency: 'CNY',
    icon: '',
    order: 0,
    type: 'savings',
    balance: 5,
    color: '#000',
  });
  const methods = [
    card,
    '中国银行储蓄卡(5678)',
    '工商银行储蓄卡(1234)',
    '中国银行信用卡(1234)',
    '账户余额',
    '余额宝',
  ];
  const drafts = routeBill(b, 'alipay', methods.map(payment));
  expect(drafts[0].walletId).toBe('first');
  expect(new Set(drafts.map((r) => r.walletId)).size).toBe(methods.length);
  expect(b.wallets[0].balance).toBe(5);
});
it('支付宝草稿缺少付款字段时禁止默认扣余额', () => {
  const draft = payment('余额');
  delete draft.billMethod;
  expect(() => routeBill(emptyBook(), 'alipay', [draft])).toThrow('扣款账户不明');
});
it('组合付款、海外及亲情卡不能静默扣支付宝余额', () => {
  for (const method of [card + '&余额宝', '海外支付方式', '亲情卡(测试)', '花呗', '银行卡', '']) {
    expect(funding('alipay', method)).toBeUndefined();
    expect(() => routeBill(emptyBook(), 'alipay', [payment(method)])).toThrow();
  }
});
it('商品优先于错标的平台大类；关闭和不计收支记录不参与消费，余额宝只划转一次', () => {
  const result = parseBillGrid([
    header,
    row('1', '369 EXPRESS SDN BHD', card),
    row('2', '味多美(地铁店)', card, '交通出行'),
    row('3', '亲情卡商家', '亲情卡', '日用百货', '不计收支'),
    row('4', '关闭订单', card, '餐饮美食', '支出', '交易关闭'),
    row('5', '退款订单', card, '退款', '不计收支', '退款成功'),
    row('6', '余额宝', '账户余额', '投资理财', '不计收支', '交易成功', '转账收款到余额宝'),
  ]);
  expect(result.rows.map((r) => r.category)).toEqual(['food', 'food']);
  expect(result.skipped).toBe(3);
  expect(result.movements).toHaveLength(1);
  const b = emptyBook(),
    m = result.movements![0];
  appendRows(b, routeBill(b, 'alipay', [{ ...payment('余额'), type: 'transfer', movement: m }]));
  expect(b.transactions[0].type).toBe('transfer');
  expect(b.wallets.map((w) => walletBalance(w, b.transactions))).toEqual([-35.61, 35.61]);
  expect(
    markDuplicates(result.rows, [{ ...payment('余额'), importId: orderKey(result.rows[0]) }]).map(
      (r) => r.suspiciousDup,
    ),
  ).toEqual([true, false]);
});
