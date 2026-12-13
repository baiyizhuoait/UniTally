import type { Book, Draft } from './ledger';
import type { Category } from '@/types';

// Import labels are ordinary categories. Create only those actually used, in the ledger transaction.
export const billLabels: Category[] = [
  { id: 'received', name: '收款待核对', icon: '📥', color: '#64748b', order: 32 },
  { id: 'travel', name: '旅行服务', icon: '🧳', color: '#0369a1', order: 33 },
  { id: 'repaid', name: '周转回款', icon: '🔁', color: '#0e7490', order: 25 },
  { id: 'repay_review', name: '回款待核对', icon: '🗂️', color: '#d97706', order: 26 },
  { id: 'laundry', name: '洗衣', icon: '🧺', color: '#0891b2', order: 27 },
  { id: 'fee', name: '手续费', icon: '🧾', color: '#64748b', order: 28 },
  { id: 'topup', name: '钱包充值', icon: '💳', color: '#0284c7', order: 29 },
  { id: 'reversal', name: '冲正抵消', icon: '↩️', color: '#64748b', order: 30 },
  { id: 'cashback', name: '消费返现', icon: '🪙', color: '#16a34a', order: 31 },
  { id: 'loan_out', name: '借出待核对', icon: '🤝', color: '#a16207', order: 23 },
  { id: 'bridge_out', name: '周转待核对', icon: '🔄', color: '#0f766e', order: 24 },
  { id: 'personal_care', name: '美发护理', icon: '✂️', color: '#b45309', order: 22 },
  { id: 'fare_share', name: '车费转账', icon: '🚕', color: '#2563eb', order: 15 },
  { id: 'digital', name: '数字服务', icon: '💻', color: '#4f46e5', order: 16 },
  { id: 'refund', name: '退款退回', icon: '↩️', color: '#059669', order: 17 },
  { id: 'red_packet', name: '红包奖励', icon: '🧧', color: '#e11d48', order: 18 },
  { id: 'family', name: '家庭往来', icon: '🏠', color: '#0d9488', order: 19 },
  { id: 'retail', name: '自动零售', icon: '🛒', color: '#64748b', order: 20 },
  { id: 'delivery', name: '快递寄存', icon: '📦', color: '#0284c7', order: 21 },
];

export function installBillCategories(book: Book, drafts: Draft[]) {
  for (const label of billLabels) {
    if (drafts.some((d) => d.category === label.id) && !book.categories.some((c) => c.id === label.id))
      book.categories.push({ ...label, order: Math.max(0, ...book.categories.map((c) => c.order)) + 1 });
  }
}

export type BillDecision = { category: string | null; confidence: number; reason: string };
const known = (category: string, reason: string): BillDecision => ({ category, confidence: 0.9, reason });
const review = (reason: string): BillDecision => ({ category: null, confidence: 0, reason });

export function isWechatPosted(status: string, direction: 'income' | 'expense', kind: string) {
  if (direction === 'income') return /退款$/.test(kind) && /^已(?:全额|部分)?退款/.test(status);
  return (
    (kind === '扫二维码付款' && status === '已转账') ||
    (kind === '转账' && status === '对方已退还') ||
    (kind === '商户消费' && /^已(?:全额退款|(?:部分)?退款[（(]?[¥￥]\d)/.test(status))
  );
}

// Test the account label before the nickname in parentheses. Merchant payments never use this rule.
function isFullName(label: string) {
  const name = label
    .replace(/\s*[（(].*$/, '')
    .replace(/小号$/, '')
    .trim();
  if (
    /老师|先生|女士|老板|大师|师傅|同学|司机|负责人|前台|助理|代购|代充|客服|小店|公司|收款|商行|超市|便利|食堂|小吃|餐厅|拉面|师兄|师姐|经理|工作室/.test(
      name,
    )
  )
    return false;
  return /^(?:欧阳|诸葛|司马|上官|夏侯|慕容|令狐|皇甫|尉迟|东方|公孙|长孙|[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮齐康伍余元卜顾孟平黄和穆萧尹姚邵汪祁毛禹狄米贝明臧戴宋庞熊纪舒屈项祝董梁杜阮蓝闵季贾路江童颜郭梅盛林钟徐邱骆高夏蔡田胡凌霍虞柯管卢房解应宗丁邓曾刘万龙段武邢程龚洪侯白崔左肖向辛谭陆廖黎赖尧覃邝文卓简牛温樊石])[\u3400-\u9fff]{1,2}$/.test(
    name,
  );
}

const industries: [RegExp, string, string][] = [
  [/缴纳电费|电费|水费|物业费|房租|公寓租金/, 'housing', '住房及水电'],
  [/云空间|云存储|连续包月|连续包年|APPLE\.COM\/BILL|DEEPSEEK|API服务/, 'digital', '数字订阅或接口服务'],
  [/医药费|卫生服务中心|医院|药房|药店/, 'medical', '医疗或药房'],
  [/XIAMENUNIVERSITYMSIA|学费|图书店|教材|PRINTING|打印店/, 'education', '院校、图书或打印'],
  [/联通|中国移动|中国电信|话费充值/, 'telecom', '通信服务'],
  [/快递|行李管家|行李寄存/, 'delivery', '寄递或行李服务'],
  [/售货机|智能货柜|DVENDSTECH/, 'retail', '自助零售'],
  [
    /景区门票|演出赛事|微票房|公园票款|参观预约|门票|博物|展览|动物园|猫眼|大麦网|环球度假区|旅游|公园管理处|颐和园|圆明园管理处/,
    'entertainment',
    '门票或游览',
  ],
  [
    /先乘车|乘车码|骑行|滴滴出行|曹操出行|中铁网络|广州骑安|轨道交通|游览专线|公交车|出租车|高铁票|单车/,
    'transport',
    '乘车或骑行',
  ],
  [/客栈|酒店住宿|住宿费/, 'housing', '住宿'],
  [/健身|GYM|瑜伽馆/, 'fitness', '健身服务'],
  [/手机电脑配件|手机壳|纪念品|名创优品|理然官方旗舰店/, 'shopping', '商品零售'],
  [
    /咖啡|瑞幸|LUCKINCOFFEE|星巴克|蜜雪|MIXUE|麒麟大口茶|奈雪的茶|沪上阿姨|喜茶|幸运咖|饮品|饮料|气泡|果汁|治茶|瓦缸茶|茶社|气泡水|特饮|奶茶|^DQ\b|中心DQ/,
    'drink',
    '饮品品牌或商品',
  ],
  [
    /便利店|超市|金粒门|零食乐园|美宜佳|便利蜂|罗森|悦来悦喜|桃便利|鲜风生活|淘小胖|多点新鲜|菜鲜果美|7ELEVEN|ELEVEN7|KKMART|SPEEDMART|MYNEWSRETAIL|FAMILYMART|QLMAXINCOME|OCTOBOX|SUPERMOMSDNBHD|LAWSON/,
    'grocery',
    '便利店或超市',
  ],
  [
    /美团.*点餐|大众点评点餐|桌边付|餐费|古鲁特郑州|EATHAMIENTERPRISE|FLAVORCOMPASSSDNBHD|黑色经典|餐厅|餐馆|餐饮|饭庄|饭店|小吃|食堂|美食|汉堡|吉野家|牛排|轻食|鲁菜|烤鸭|卤煮|北平宴|麦稻中式|俄士厨房|海肠捞饭|比萨|披萨|饭团|包子|烤包房|天妇罗|赛百味|烘焙|胜博殿|自助餐|烤肉|馄饨|云饺|小笼包|沙县|烤鱼|肯德基|麦当劳|必胜客|萨莉亚|寿司|拉面|蛋糕|西餐|德克士|味多美|达美乐|灌汤包|汤包|肉饼|豆汁|面馆|醉面|牛肉饼|饼店|点餐即支付|哈马尔罕|鲜鱼口店|KFC|MCDONALD|SUBWAY|HOTPOT|BAKERY|SUSHI|RESTAURANT|RESTORAN|NOODLE|RAMEN|BREAKFAST|DESSERT|FOOD|F&B|CHIFANTUAN|ROTIBOY|ROTIMAN|MAZHUANGZHUANGLUOS/i,
    'food',
    '餐饮、面包或小吃',
  ],
  [/淘宝|京东|拼多多|天猫|亚马逊/, 'shopping', '电商平台'],
];

export function wechatCategory(
  kind: string,
  merchant: string,
  item: string,
  type: 'income' | 'expense',
  status: string,
  amount: number,
): BillDecision {
  const m = merchant.trim();
  if (type === 'income' && (/退款$/.test(kind) || /^已(?:全额|部分)?退款/.test(status)))
    return known('refund', '退款按原表列收入');
  if (/微信红包/.test(kind) || (kind === '其他' && /扫码活动|红包奖励|消费者红包/.test(m)))
    return known('red_packet', '红包或活动奖励');
  if (kind === '转账' && status === '对方已退还') return known('refund', '转账已退还，保留原支出');
  if (kind === '转账' && /转账备注[:：]\s*(?:喝)?(?:奶茶|咖啡)/.test(item))
    return known('drink', '转账备注指明饮品');
  if (/^(转账|群收款|二维码收款|扫二维码付款)$/.test(kind)) {
    if (/^(爸|妈|爸爸|妈妈|父亲|母亲)(?:\s*[（(]|$)/.test(m)) return known('family', '家庭称谓');
    if (isFullName(m))
      return known(
        'fare_share',
        kind === '扫二维码付款' ? '扫码显示全名，按约定归类' : '好友全名，按约定归类',
      );
    if (kind !== '扫二维码付款') return review('非全名或未注明用途');
  }
  const norm = (s: string) =>
    s
      .normalize('NFKC')
      .toUpperCase()
      .replace(/[\s_-]+/g, '');
  const text = norm(m) + ' ' + norm(item);
  // A platform can represent a restaurant, a grocery store or a retailer.
  for (const [pattern, category, reason] of industries)
    if (pattern.test(text)) return known(category, reason);
  if (/SITRUS\/SITRUS/.test(text)) return known('grocery', '水果零售');
  if (/^美团(?:平台商户)?$/.test(m)) return review('平台未列具体店铺');
  if (kind === '扫二维码付款') return review('扫码昵称或用途不明');
  // XMUM has both food courts and shops in the same buildings. A building code alone
  // is insufficient. Restrict inferred meals to small CNY purchases at specific aliases.
  if (kind === '商户消费' && type === 'expense') {
    const shop = norm(m).replace(/\./g, '');
    if (shop === 'MINGGUISDNBHD') return known('grocery', 'Sunsuria 便利店');
    if (shop === 'SENZESTUDIO') return known('personal_care', 'Senze Studio 美发服务');
    if (/^(ALLACESUNSURIACITY|THEFLOWSGOURMETSDNBHD?)$/.test(shop)) return known('food', 'Sunsuria 餐饮店');
    if (amount <= 50) {
      if (/^(LY3SHANGYICHENG|XIAYICHENGD605|UNIQARABURA)$/.test(shop)) {
        const place = shop.startsWith('LY3') ? 'LY3' : shop === 'UNIQARABURA' ? 'Uniq' : 'D6';
        return { category: 'food', confidence: 0.75, reason: '按 XMUM ' + place + ' 档口推定餐饮' };
      }
      if (/^(LEADINGDREAMSDNBHD|369EXPRESSSDNBHD|FUDUTRADING|KAAHEONGTASTE)$/.test(shop))
        return known('food', '已确认的餐饮商户');
      if (/^(YUMMI|HUNGRYHUBPLT)$/.test(shop)) return review('名称疑似餐饮，尚未核实');
    }
  }
  return review('商户名称和商品不足以判断');
}
