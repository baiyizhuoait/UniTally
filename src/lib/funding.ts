// A payment channel and the account actually debited are independent.
export type Channel = 'wechat' | 'tng' | 'alipay';
export type Account = {
  name: string;
  currency: 'MYR' | 'CNY';
  type: 'ewallet' | 'savings' | 'credit';
  aliases: string[];
};
function account(
  name: string,
  aliases: string[] = [],
  type: Account['type'] = 'ewallet',
  currency: Account['currency'] = 'CNY',
): Account {
  return { name, aliases: [name, ...aliases], type, currency };
}
export const channels = {
  wechat: account('微信支付', ['微信', '微信零钱', '微信钱包', 'wechat', 'wechatpay', 'wechatwallet']),
  alipay: account('支付宝余额', ['支付宝', 'alipay', 'alipaybalance']),
  tng: account(
    'TNG eWallet',
    ['TNG', 'TNG Wallet', 'Touch n Go', 'Touch n Go eWallet', 'Touch n Go Wallet'],
    'ewallet',
    'MYR',
  ),
};
const yu = account('余额宝', ['支付宝余额宝', 'yuebao'], 'savings');
const wxFund = account('零钱通', ['微信零钱通'], 'savings');
function bank(method: string): Account | undefined {
  const match = /^([\u3400-\u9fff]{2,16}银行)(储蓄卡|借记卡|信用卡)?\((\d{4})\)$/.exec(method);
  if (!match) return;
  const [, issuer, kind, suffix] = match;
  const short: Record<string, string> = {
    中国银行: '中行',
    工商银行: '工行',
    建设银行: '建行',
    农业银行: '农行',
    招商银行: '招行',
  };
  const base = issuer === '中国工商银行' ? '工商银行' : issuer;
  const credit = kind === '信用卡';
  const aliases = [base, short[base], issuer, base === '工商银行' ? '中国工商银行' : '']
    .filter(Boolean)
    .flatMap((b) => (credit ? ['信用卡'] : ['', '储蓄卡', '借记卡']).map((card) => b + card + suffix));
  return account(
    base + (credit ? '信用卡' : '') + ' (' + suffix + ')',
    aliases,
    credit ? 'credit' : 'savings',
  );
}
export function funding(channel: Channel, method = ''): Account | undefined {
  if (channel === 'tng') return channels.tng;
  const parts = method
    .normalize('NFKC')
    .replace(/\s/g, '')
    .split(/[&+、]/);
  const accounts: Account[] = [];
  for (const part of parts) {
    if (!part || part === '/') continue;
    const card = bank(part);
    if (card) accounts.push(card);
    else if (channel === 'alipay' && /^(账户余额|余额|支付宝余额)$/.test(part))
      accounts.push(channels.alipay);
    else if (channel === 'alipay' && part === '余额宝') accounts.push(yu);
    else if (channel === 'wechat' && part === '零钱通') accounts.push(wxFund);
    else if (channel === 'wechat' && /^(零钱|微信零钱|微信支付)$/.test(part)) accounts.push(channels.wechat);
    else if (!/红包|抵价券|优惠|立减|笔笔减|抵扣|随机减/.test(part)) return;
  }
  if (accounts.length === 1) return accounts[0];
  if (!method || method === '/') return channel === 'wechat' ? channels.wechat : undefined;
}
export function fundingIssue(channel: Channel, method: string) {
  if (funding(channel, method)) return '';
  if (/海外支付/.test(method)) return '海外支付，核对 TNG 后避免重复扣款';
  if (/[&+]/.test(method)) return '组合付款，缺少分摊金额';
  return '未明确收付款账户';
}
export type Movement = {
  from: Account;
  to: Account;
  amount: number;
  datetime: string;
  txId: string;
  note: string;
};
export function internalMovement(
  channel: Channel,
  kind: string,
  merchant: string,
  item: string,
  method: string,
): Pick<Movement, 'from' | 'to'> | undefined {
  if (channel === 'wechat') {
    const inbound = kind.match(/^转入零钱通-来自(.+)$/);
    const outbound = kind.match(/^零钱通转出-到(.+)$/);
    if (inbound) {
      const from = funding(channel, inbound[1]);
      if (from && from !== wxFund) return { from, to: wxFund };
    }
    if (outbound) {
      const to = funding(channel, outbound[1]);
      if (to && to !== wxFund) return { from: wxFund, to };
    }
  }
  if (channel === 'alipay') {
    if (
      kind === '投资理财' &&
      /^(余额宝-自动转入|转账收款到余额宝)$/.test(item) &&
      (!method || funding(channel, method) === channels.alipay)
    )
      return { from: channels.alipay, to: yu };
    if (kind === '账户存取' && /^提现/.test(item) && funding(channel, method) === channels.alipay) {
      const to = bank(merchant.normalize('NFKC').replace(/\s/g, ''));
      if (to) return { from: channels.alipay, to };
    }
  }
}
