import { wechatCategory, type BillDecision } from './wechatBill';
import { tngCategory } from './tngBill';
const types: Record<string, string> = {
  餐饮美食: 'food',
  交通出行: 'transport',
  日用百货: 'grocery',
  数码电器: 'shopping',
  医疗健康: 'medical',
  服饰装扮: 'clothing',
  运动户外: 'fitness',
  美容美发: 'personal_care',
  文化休闲: 'entertainment',
  教育培训: 'education',
  家居家装: 'housing',
};
const specific: [RegExp, string, string][] = [
  [
    /^TRANSPORT$|^GRAB TRANSPORT|^GPAY NETWORK.* TRANSPORT|哈啰出行|高德顺风车|火车票/,
    'transport',
    '乘车或骑行',
  ],
  [/酒店|客栈/, 'housing', '住宿'],
  [/TRA[E]会员|剪映会员|网盘|DEEPSEEK|API服务|连续包月/, 'digital', '软件与订阅'],
  [/国际转运|EXPORTLOGISTICS/, 'delivery', '寄递服务'],
  [/LAKEFRONTCAFE|RUYICAFE|KOPITIAM|ORIENTAL KOPI|味多美|SUSHIPLUS|TACO BELL|GOURMET/, 'food', '餐饮商户'],
  [/HAPPY TEA|HERO TEA|JUICIE FRUTTIE|JUICES|YOGURT/, 'drink', '饮品商户'],
  [/MINGGUI|都市优选/, 'grocery', '便利店或超市'],
  [/图文快印|HEYSTATIONERY/, 'education', '文具或打印'],
  [/STEAM PURCHASE|MUSEUM|门票/, 'entertainment', '娱乐或参观'],
  [/新加坡入境|ELECTRONIC ARRIVAL/, 'travel', '旅行服务'],
  [/话费|中国联通/, 'telecom', '通讯'],
  [/芦荟胶|沐浴/, 'personal_care', '个人护理'],
];
export function alipayCategory(
  kind: string,
  merchant: string,
  item: string,
  type: 'income' | 'expense',
  amount: number,
): BillDecision {
  const known = (category: string, reason: string): BillDecision => ({ category, confidence: 0.9, reason });
  const hold = (reason: string): BillDecision => ({ category: null, confidence: 0, reason });
  if (type === 'income') {
    if (kind === '退款' || /^退款-/.test(item)) return known('refund', '退款按原方向保留');
    return known('received', '收款用途待核对');
  }
  if (
    !merchant ||
    merchant === '?' ||
    (/收钱码收款/.test(item) && (!types[kind] || kind === '教育培训' || kind === '文化休闲'))
  )
    return hold('收款码用途不明确');
  const text = (merchant + ' ' + item).normalize('NFKC').toUpperCase();
  for (const [pattern, category, reason] of specific) if (pattern.test(text)) return known(category, reason);
  const shared = wechatCategory('商户消费', merchant, item, 'expense', '支付成功', amount);
  if (shared.category) return shared;
  const [category, reason] = tngCategory('Payment', merchant, 'Success', amount);
  if (category) return known(category, reason);
  if (kind === '数码电器' && /^Alipay for /i.test(item)) return hold('境外商户未列商品');
  if (types[kind]) return known(types[kind], '支付宝分类 · ' + kind);
  return hold('商品与商户信息不足');
}
