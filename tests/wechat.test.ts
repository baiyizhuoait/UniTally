import { it, expect, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
import { applyOutflowRules, isProvisional } from '@/lib/billImport';
import {
  parseBillGrid,
  billReviewGroups,
  assignBillCategory,
  markDuplicates,
  orderKey,
  needsBillReview,
} from '@/lib/billImport';
import { appendRows, emptyBook } from '@/lib/ledger';

const headers = [
  '交易时间',
  '交易类型',
  '交易对方',
  '商品',
  '收/支',
  '金额(元)',
  '支付方式',
  '当前状态',
  '交易单号',
  '商户单号',
  '备注',
];
const entry = (
  id: string,
  name: string,
  kind = '商户消费',
  item = '/',
  dir = '支出',
  status = '支付成功',
) => ['2026-01-02 11:20:00', kind, name, item, dir, '¥23.65', '零钱', status, id, '', ''];
const parse = (...entries: string[][]) => parseBillGrid([headers, ...entries]);

it('只对非商户全名使用车费规则，保留收支方向', () => {
  const { rows } = parse(
    entry('1', '张三（同学）', '转账', '/', '收入', '已存入零钱'),
    entry('2', '欧阳小明', '扫二维码付款', '/', '支出', '已转账'),
    entry('3', '张三'),
    entry('4', '张三', '商户消费', '美团/大众点评点餐订单'),
    entry('5', '张老师', '转账'),
    entry('6', '张三', '微信红包'),
  );
  expect(rows.map((r) => r.category)).toEqual(['fare_share', 'fare_share', '', 'food', '', 'red_packet']);
  expect(rows.slice(0, 2).map((r) => r.type)).toEqual(['income', 'expense']);
});
it('保留有明确退款状态的原始扣款与退款，忽略零钱通和已关闭订单', () => {
  const { rows, skipped } = parse(
    entry('1', '麦当劳', '商户消费', '/', '支出', '已退款(¥23.65)'),
    entry('2', '麦当劳', '商户消费-退款', '/', '收入', '已退款¥23.65'),
    entry('3', '零钱通', '转入零钱通', '/', '/', '已到账'),
    entry('4', '店家', '商户消费', '/', '支出', '交易关闭'),
    entry('5', '张三', '转账', '/', '支出', '对方已退还'),
  );
  expect(skipped).toBe(2);
  expect(rows.map((r) => [r.category, r.type])).toEqual([
    ['food', 'expense'],
    ['refund', 'income'],
    ['refund', 'expense'],
  ]);
});
it('只批改同方向同类型待确认记录，保留具体商品、已选分类及重复行', () => {
  const { rows } = parse(
    entry('1', '美团'),
    entry('2', '美团'),
    entry('2', '美团'),
    entry('3', '美团', '商户消费', '瑞幸咖啡'),
    entry('4', '美团', '商户消费', '便利店'),
    entry('5', '美团', '商户消费', '/', '收入'),
  );
  const groups = billReviewGroups(rows);
  expect(groups.map((g) => g.length)).toEqual([2, 1]);
  const next = assignBillCategory(rows, new Set(groups[0].map((r) => r.id)), 'shopping');
  expect(next.map((r) => r.category)).toEqual(['shopping', 'shopping', '', 'drink', 'grocery', '']);
  expect(billReviewGroups(next)).toHaveLength(1);
  expect(needsBillReview({ ...next[0], catSource: 'llm' })).toBe(true);
});
it('同日同金额的不同微信单可分批导入，备份中保留的单号防止重复导入', () => {
  const { rows } = parse(entry('1', '李明', '转账'), entry('2', '店家'));
  const b = emptyBook();
  b.wallets.push({
    id: 'cash',
    type: 'cash',
    balance: 0,
    currency: 'CNY',
    name: 'test',
    icon: '',
    color: '#fff',
    order: 0,
  });
  const r = rows[0];
  appendRows(b, [
    {
      type: r.type,
      amount: r.amount,
      currency: 'CNY',
      datetime: r.datetime,
      category: r.category,
      importId: orderKey(r),
      platformId: 'cash',
      walletId: 'cash',
      note: '',
    },
  ]);
  expect(b.categories.filter((c) => c.name === '车费转账')).toHaveLength(1);
  expect(markDuplicates(rows, b.transactions).map((x) => x.suspiciousDup)).toEqual([true, false]);
  expect(
    markDuplicates(rows, [{ ...b.transactions[0], importId: undefined }]).every((x) => x.suspiciousDup),
  ).toBe(true);
});

it('XMUM 档口只推断小额消费，不按楼号、地名或相似名称批量套用', () => {
  const big = entry('9', 'LY3SHANGYICHENG');
  big[5] = '¥2000';
  const { rows } = parse(
    entry('1', 'LY3SHANGYICHENG'),
    entry('2', 'XIAYICHENGD605'),
    entry('3', 'UNIQARABURA'),
    entry('4', 'MING GUI SDN BHD'),
    entry('5', 'SENZE STUDIO'),
    entry('6', 'LY3便利店'),
    entry('7', 'XMUM D6'),
    entry('8', '369 EXPRESS SDN BHD'),
    big,
    entry('10', 'LY3SHANGYICHENG', '商户消费-退款', '/', '收入', '已全额退款'),
  );
  expect(rows.map((r) => r.category)).toEqual([
    'food',
    'food',
    'food',
    'grocery',
    'personal_care',
    'grocery',
    '',
    'food',
    '',
    'refund',
  ]);
  expect(rows[0].reason).toContain('推定');
  expect(billReviewGroups(rows).length).toBe(2);
});

it('四家餐饮用完整收款名匹配，收入与同名变体不套用', () => {
  const { rows } = parse(
    ...[
      'LEADING DREAM SDN. BHD.',
      '369 EXPRESS SDN BHD',
      'FUDU TRADING',
      'KAAHEONGTASTE',
      'FUDU TRADING PLUS',
    ].map((m, i) => entry(String(i), m)),
    entry('6', 'KAAHEONGTASTE', '商户消费', '/', '收入'),
  );
  expect(rows.map((r) => r.category)).toEqual(['food', 'food', 'food', 'food', '', '']);
});
it('只按确认的单号和分币金额标记借出、周转，其他订单、退款和重复行保持原状', async () => {
  vi.stubGlobal('crypto', webcrypto);
  try {
    const key = (id: string) =>
      createHash('sha256')
        .update('wechat|' + id + '|2365')
        .digest('hex');
    const cfg =
      key('1') + ':loan_out,' + key('2') + ':bridge_out,' + key('3') + ':loan_out,' + key('4') + ':loan_out';
    const altered = entry('3', '示例');
    altered[5] = '23.66';
    const { rows } = parse(
      entry('1', '示例'),
      entry('2', '示例二'),
      entry('5', '示例'),
      altered,
      entry('4', '示例', '转账-退款', '/', '收入', '已全额退款'),
      entry('1', '示例'),
    );
    const result = await applyOutflowRules(rows, cfg);
    expect(result.map((r) => r.category)).toEqual(['loan_out', 'bridge_out', '', '', 'refund', '']);
    expect(result.filter(isProvisional)).toHaveLength(2);
    expect(result.map((r) => [r.type, r.amount])).toEqual(rows.map((r) => [r.type, r.amount]));
  } finally {
    vi.unstubAllGlobals();
  }
});
