// Regression coverage for the December review. No real credentials or external services.
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { commitBook } from '@/lib/ledger';
import React, { type ReactNode } from 'react';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { toast } from 'sonner';
import { AppProvider, useApp } from '@/contexts/AppContext';
import { SubscriptionProvider } from '@/contexts/SubscriptionContext';
import MyAssets from '@/pages/MyAssets';
import DataDashboard from '@/pages/DataDashboard';
import DataExportImport from '@/components/DataExportImport';
import AiBillImportModal from '@/components/AiBillImportModal';
import Layout from '@/components/Layout';
import AddTransactionModal from '@/components/AddTransactionModal';
import ExchangeRateChart from '@/components/ExchangeRateChart';
import ScreenshotModal from '@/components/ScreenshotModal';
import AiInsightCard from '@/components/AiInsightCard';
import { testConnection } from '@/lib/aiConfig';
import * as shots from '@/lib/screenshotParse';
import { NotificationProvider, useNotificationManager } from '@/components/NotificationCenter';
import { ruleQuickParse, parseTransaction } from '@/lib/aiParse';
import { mapAiPrefill } from '@/lib/aiPrefill';
import { markDuplicates, parseBillGrid } from '@/lib/billImport';
import { insightFingerprint, buildMonthlyPayload } from '@/lib/aiInsights';
import { saveAiConfig, clearAiConfig, loadAiConfigByProvider } from '@/lib/aiConfig';
import { getLatestCachedRate, fetchHistoricalRates, getCachedHistoricalDates } from '@/lib/exchangeRates';
import type { Wallet, Transaction, Budget } from '@/types';

vi.mock('@/lib/auth', () => ({
  authService: {
    isAuthenticated: () => true,
    getCurrentUser: () => ({ id: 'demo', name: 'Demo', email: 'demo@example.invalid' }),
  },
}));
const cash: Wallet = {
  id: 'a',
  type: 'cash',
  currency: 'CNY',
  balance: 0,
  name: '现金',
  color: '#112233',
  icon: '',
  order: 0,
};
const myr: Wallet = { ...cash, id: 'b', name: '马币卡', currency: 'MYR', balance: 60 };
const tx: Transaction = {
  id: 't',
  walletId: 'a',
  platformId: 'p',
  datetime: '2026-01-02T12:30',
  createdAt: 1,
  amount: 10,
  currency: 'CNY',
  category: 'food',
  note: '模拟午饭',
  type: 'expense',
};
const budget: Budget = {
  id: 'q',
  name: '模拟季度预算',
  startDate: '2026-01-01',
  endDate: '2026-04-01',
  category: 'all_expenses',
  amount: 100,
  createdAt: 1,
  note: '',
  notifyEnabled: true,
};
const grid = [
  ['交易时间', '收/支', '金额(元)', '当前状态', '交易对方', '交易单号'],
  ['2026-01-02 12:30', '支出', '¥10.00', '支付成功', '模拟午饭', 'A001'],
];
const config = {
  provider: 'openai_compatible' as const,
  baseUrl: 'https://example.invalid',
  apiKey: 'dummy',
  model: 'mock',
};
function put(key: string, value: unknown) {
  localStorage.setItem('mcb_demo_' + key, JSON.stringify(value));
}
function read(key: string) {
  return JSON.parse(localStorage.getItem('mcb_demo_' + key) || 'null');
}
let app: ReturnType<typeof useApp>;
function Probe() {
  app = useApp();
  return null;
}
async function mount(children: ReactNode) {
  const view = render(
    <MemoryRouter>
      <SubscriptionProvider>
        <AppProvider>
          <Probe />
          {children}
        </AppProvider>
      </SubscriptionProvider>
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(app.snapshot).toBeTruthy();
    expect(app.latestRate).toBeCloseTo(0.6);
  });
  return view;
}
function net() {
  return screen.getByText('净资产总额').nextElementSibling?.textContent;
}
beforeEach(async () => {
  if ((await indexedDB.databases()).some((d) => d.name === 'unitally-books')) {
    const db = await openDB('unitally-books');
    await db.clear('books');
    await db.clear('rollback');
    db.close();
  }

  localStorage.clear();
  localStorage.setItem('mcb_currencies', JSON.stringify(['CNY', 'MYR', 'USD']));
  put('wallets', [cash, myr]);
  put('budgets', [budget]);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ result: 'success', rates: { CNY: 1, MYR: 0.6, USD: 0.125, EUR: 0.1 } }),
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('01 查另一币对不应改变原账本净资产', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  await mount(
    <>
      <MyAssets />
      <section data-testid="chart">
        <ExchangeRateChart compact currencies={['CNY', 'MYR', 'USD']} />
      </section>
    </>,
  );
  expect(net()).toBe('¥100.00');
  const chart = screen.getByTestId('chart');
  const clickCurrency = (label: string) =>
    fireEvent.click(Array.from(chart.querySelectorAll('span')).find((s) => s.textContent === label)!);
  clickCurrency('MYR');
  await act(async () => {
    clickCurrency('USD');
  });
  expect(chart.textContent).toContain('USD');
  expect(net()).toBe('¥100.00');
});
it('02 第三币种 10 USD 按模拟汇率应显示为 80 CNY', async () => {
  put('wallets', [{ ...cash, currency: 'USD', balance: 10 }]);
  await mount(<MyAssets />);
  expect(net()).toBe('¥80.00');
});
it('03 现金 1000 欠款 300 时净资产应为 700', async () => {
  put('wallets', [
    { ...cash, balance: 1000 },
    { ...cash, id: 'cc', type: 'credit', balance: -300, creditLimit: 2000 },
  ]);
  await mount(<MyAssets />);
  expect(net()).toBe('¥700.00');
});
it.each(['CNY', 'MYR'])('编辑 %s 转账备注时保留平台、订单和到账金额', async (currency) => {
  const transfer: Transaction = {
    ...tx,
    type: 'transfer',
    category: 'transfer',
    fromWalletId: 'a',
    toWalletId: 'b',
    fromAmount: 10,
    toAmount: 6,
    fromCurrency: 'CNY',
    toCurrency: currency,
    importId: 'fixture-id',
  };
  put('wallets', [cash, { ...myr, currency }]);
  put('transactions', [transfer]);
  function Editor() {
    const { transactions } = useApp();
    return transactions.length ? (
      <AddTransactionModal open onClose={() => {}} editTransaction={transactions[0]} />
    ) : null;
  }
  await mount(<Editor />);
  fireEvent.change(screen.getByDisplayValue(transfer.note), { target: { value: '已确认' } });
  fireEvent.click(screen.getByText('保存修改'));
  await waitFor(() => expect(app.transactions[0]).toMatchObject({ ...transfer, note: '已确认' }));
});

it('04 交易 CSV 往返保留跨币转账两端', async () => {
  const transfer = {
    ...tx,
    type: 'transfer',
    category: 'transfer',
    fromWalletId: 'a',
    toWalletId: 'b',
    fromAmount: 10,
    toAmount: 6,
    fromCurrency: 'CNY',
    toCurrency: 'MYR',
  };
  put('transactions', [transfer]);
  let csv!: Blob;
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL(blob: Blob) {
        csv = blob;
        return 'blob:mock';
      }
      static revokeObjectURL() {}
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const view = await mount(<DataExportImport />);
  fireEvent.click(screen.getByText('导出为CSV文件'));
  await act(async () => {
    expect(await app.clearTransactions()).toBe(true);
  });
  expect(app.transactions).toHaveLength(0);
  fireEvent.change(view.container.querySelector('input[accept=".csv"]')!, {
    target: { files: [new File([csv], 'test.csv')] },
  });
  await waitFor(() => expect(app.transactions.length).toBe(1));
  expect(app.transactions[0]).toMatchObject({
    type: 'transfer',
    fromWalletId: 'a',
    toWalletId: 'b',
    fromAmount: 10,
    toAmount: 6,
    fromCurrency: 'CNY',
    toCurrency: 'MYR',
  });
});
it('05 编辑季度预算只改备注后结束日应不变，币种也应保存', async () => {
  await mount(<DataDashboard />);
  fireEvent.click(screen.getByText(budget.name));
  fireEvent.change(document.querySelector('textarea')!, { target: { value: '更新备注' } });
  fireEvent.click(screen.getByText('保存修改'));
  await waitFor(() => expect(app.budgets[0].note).toBe('更新备注'));
  expect((await commitBook('demo', null)).book.budgets[0]).toMatchObject({
    note: '更新备注',
    endDate: '2026-04-01',
    currency: 'CNY',
  });
});
it('06 80 MYR 折成 133.33 CNY，100 CNY 预算应有超支通知', async () => {
  put('transactions', [{ ...tx, amount: 80, currency: 'MYR' }]);
  function Alerts() {
    const { notifications } = useNotificationManager();
    return <div data-testid="over">{notifications.filter((n) => n.type === 'budget_over').length}</div>;
  }
  await mount(
    <NotificationProvider>
      <Alerts />
    </NotificationProvider>,
  );
  expect(screen.getByTestId('over').textContent).toBe('1');
});
it('07 智能粘贴提示中的解析按钮能正常调用', async () => {
  const custom = vi.spyOn(toast, 'custom').mockReturnValue('audit');
  await mount(
    <Layout>
      <div>测试</div>
    </Layout>,
  );
  fireEvent.paste(document.body, { clipboardData: { getData: () => '支付成功 ¥12.00 商户：咖啡店' } });
  expect(custom).toHaveBeenCalled();
  const popup = custom.mock.calls[0][0]('audit') as React.ReactElement<{ children: React.ReactElement[] }>;
  const buttons = popup.props.children[2] as React.ReactElement<{ children: React.ReactElement[] }>;
  const parse = buttons.props.children[0] as React.ReactElement<{ onClick: () => void }>;
  await act(async () => {
    parse.props.onClick();
  });
  await waitFor(() => expect(screen.getByDisplayValue('12')).toBeTruthy());
});
it('08 README 泰铢示例，未启用 THB 也不可直接改标人民币', () => {
  const rawInput = '昨天在泰国花了500株';
  const { result } = ruleQuickParse(rawInput, { primaryCurrency: 'CNY' });
  expect(result.currency).toBe('THB');
  expect(
    mapAiPrefill({ result, rawInput, channel: 'rule' }, [cash, myr], ['CNY', 'MYR'], 'CNY'),
  ).toMatchObject({ amount: '500', currency: 'THB' });
});
it('09 仅知转出金额时，跨币到账额应留空待确认', () => {
  const rawInput = '从现金转100元到马币卡';
  const { result } = ruleQuickParse(rawInput, { primaryCurrency: 'CNY' });
  expect(
    mapAiPrefill({ result, rawInput, channel: 'rule' }, [cash, myr], ['CNY', 'MYR'], 'CNY'),
  ).toMatchObject({ tab: 'transfer', fromAmount: '100', toAmount: '' });
});
it.each([
  ['10 房租 ¥1,234.56', 1234.56],
  ['11 房租 1,234.56元', 1234.56],
] as const)('%s 应完整识别千位分隔', async (label, expected) => {
  const out = await parseTransaction(label.slice(3), {
    mode: 'auto',
    config,
    plan: 'free',
    primaryCurrency: 'CNY',
    wallets: [cash],
    authToken: null,
    proxyBase: '',
  });
  expect({
    amount: out.result.amount,
    channel: out.channel,
    confidence: out.result.confidence,
  }).toMatchObject({ amount: expected });
});
it('12 付款小票上的收款方不是本人收入', () => {
  expect(ruleQuickParse('支付成功 ¥12.00 收款方：咖啡店', { primaryCurrency: 'CNY' }).result.type).toBe(
    'expense',
  );
});
it('13 MYR 主币下导入微信金额(元)，保留人民币', async () => {
  localStorage.setItem('mcb_currencies', JSON.stringify(['MYR', 'CNY']));
  // 此场景汇率对相反，因此不使用 mount 内针对 CNY/MYR 的等待条件。
  const view = render(
    <SubscriptionProvider>
      <AppProvider>
        <Probe />
        <AiBillImportModal open onClose={() => {}} />
      </AppProvider>
    </SubscriptionProvider>,
  );
  await waitFor(() => expect(app.snapshot).toBeTruthy());
  const file = {
    name: 'bill.csv',
    arrayBuffer: async () => new TextEncoder().encode(grid.map((r) => r.join(',')).join('\n')).buffer,
  };
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [file] } });
  fireEvent.click(await screen.findByText(/导入所选/));
  await waitFor(() => expect(app.transactions[0]).toMatchObject({ amount: 10, currency: 'CNY' }));
  expect(app.wallets.find((w) => w.id === app.transactions[0].walletId)).toMatchObject({
    currency: 'CNY',
    type: 'ewallet',
    name: '微信支付',
  });
  expect(app.platforms.find((w) => w.id === app.transactions[0].platformId)?.name).toBe('微信支付');
});
it('14 同日、同额、同方向，币种不同不应仅凭数字判重', () => {
  const rows = parseBillGrid(grid).rows.map((r) => ({ ...r, currency: 'CNY' }));
  expect(markDuplicates(rows, [{ ...tx, currency: 'MYR' }])[0].suspiciousDup).toBe(false);
});
it('15 将支出改成收入后，月报指纹应改变', () => {
  const income = { ...tx, type: 'income' as const };
  const opts = { month: '2026-01', primaryCurrency: 'CNY' };
  expect(buildMonthlyPayload([income], opts).totalExpense).toBe(0);
  expect(insightFingerprint([tx], opts.month)).not.toBe(insightFingerprint([income], opts.month));
});
it('16 清除配置后不应重新读到原供应商密钥', () => {
  saveAiConfig('demo', config);
  clearAiConfig('demo');
  expect(loadAiConfigByProvider('demo', 'openai_compatible')?.apiKey).not.toBe(config.apiKey);
});
it('17 模拟两标签顺序提交，后一份不能抹掉前一份交易', async () => {
  await mount(null);
  // 两个 Provider 各自持有旧内存快照，共用同一 IndexedDB。
  const first = app;
  await mount(null);
  const second = app;
  await act(async () => {
    await Promise.all([
      first.addTransaction({ ...tx, note: '第一笔' }),
      second.addTransaction({ ...tx, note: '第二笔' }),
    ]);
  });
  await act(async () => {
    await commitBook('demo', null);
  });
  expect((await commitBook('demo', null)).book.transactions.map((t: Transaction) => t.note).sort()).toEqual(
    ['第一笔', '第二笔'].sort(),
  );
});
it('18 通过 EUR 交叉换算时比值方向正确', async () => {
  // 本次拉取以 EUR 为基准，两个非基准币对并无直接缓存。
  vi.mocked(fetch).mockResolvedValueOnce({
    ok: true,
    json: async () => ({ result: 'success', rates: { EUR: 1, GBP: 2, SGD: 4 } }),
  } as Response);
  const { fetchLatestRate } = await import('@/lib/exchangeRates');
  await fetchLatestRate('EUR', 'GBP');
  expect(getLatestCachedRate('GBP', 'SGD')).toBeCloseTo(2);
});
it('19 请求 30 天历史汇率应有历史数据而非仅今天', async () => {
  vi.mocked(fetch).mockResolvedValueOnce({
    ok: true,
    json: async () =>
      ['2026-01-01', '2026-01-02'].map((date) => ({ date, base: 'CNY', quote: 'MYR', rate: 0.6 })),
  } as Response);
  await fetchHistoricalRates('CNY', 'MYR', 30);
  expect(getCachedHistoricalDates().length).toBeGreaterThan(1);
});
async function previewBill() {
  await waitFor(() => expect(app.snapshot).toBeTruthy());
  const file = {
    name: 'bill.csv',
    arrayBuffer: async () => new TextEncoder().encode(grid.map((r) => r.join(',')).join('\n')).buffer,
  };
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
  await screen.findByText(/导入所选/);
}
it('20 写入失败时不能提示导入成功', async () => {
  const ok = vi.spyOn(toast, 'success').mockReturnValue('ok');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await mount(<AiBillImportModal open onClose={() => {}} />);
  await previewBill();
  const failure = vi.spyOn(toast, 'error').mockReturnValue('error');
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new DOMException('模拟空间不足', 'QuotaExceededError');
  });
  fireEvent.click(screen.getByText(/导入所选/));
  await waitFor(() => expect(failure).toHaveBeenCalled());
  expect(put).toHaveBeenCalled();
  expect((await commitBook('demo', null)).book.transactions).toEqual([]);
  expect(screen.getByText(/导入所选/)).toBeTruthy();
  expect(ok).not.toHaveBeenCalled();
});
it('21 重新打开批量导入后不能直接再入同一份旧账单', async () => {
  function Panel() {
    const [open, setOpen] = React.useState(true);
    return (
      <>
        <button onClick={() => setOpen(true)}>重新打开</button>
        <AiBillImportModal open={open} onClose={() => setOpen(false)} />
      </>
    );
  }
  await mount(<Panel />);
  await previewBill();
  fireEvent.click(screen.getByText(/导入所选/));
  await waitFor(() => expect(app.transactions).toHaveLength(1));
  fireEvent.click(screen.getByText('重新打开'));
  const old = screen.queryByText(/导入所选/);
  expect(old === null || (old as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(app.transactions).toHaveLength(1));
});
it('22 截图结果手工清空金额后不能保存零元交易', async () => {
  put('ai_shot_config', { ...config, provider: 'vl_openai' });
  vi.spyOn(shots, 'compressImage').mockResolvedValue('data:image/png;base64,AA==');
  vi.spyOn(shots, 'parseScreenshot').mockResolvedValue({
    provider: 'vl_openai',
    transactions: [{ ...tx, type: 'expense', merchant: '模拟商家', confidence: 0.8 }],
  });
  const view = await mount(<ScreenshotModal open onClose={() => {}} />);
  fireEvent.change(view.container.querySelector('input[type=file]')!, {
    target: { files: [new File([], 'mock.png')] },
  });
  fireEvent.click(await screen.findByText('开始识别'));
  const amount = await screen.findByRole('spinbutton');
  fireEvent.change(amount, { target: { value: '' } });
  fireEvent.blur(amount);
  fireEvent.click(screen.getByText(/导入所选/));
  expect(app.transactions.map((t) => t.amount)).not.toContain(0);
});
it('23 已启用规则模式时快捷输入不应显示云端直连', async () => {
  saveAiConfig('demo', config);
  put('ai_parse_mode', 'rule_only');
  await mount(
    <Layout>
      <span>模拟</span>
    </Layout>,
  );
  fireEvent.click(screen.getByText('+'));
  expect(screen.queryByText(/BYOK 直连/)?.textContent).toBeUndefined();
});
it('24 选中未配置的本地截图服务时不能沿用之前的云端地址', async () => {
  put('ai_shot_config', { ...config, apiKey: '', provider: 'vl_openai' });
  await mount(<ScreenshotModal open onClose={() => {}} />);
  fireEvent.click(screen.getByText(/自定义本地模型/));
  expect((screen.getByPlaceholderText('http://localhost:8765') as HTMLInputElement).value).not.toBe(
    config.baseUrl,
  );
});
it('25 读取失败不能用空数组覆写仅有的账本原文', async () => {
  const damaged = '[{"note":"测试残片"';
  localStorage.setItem('mcb_demo_transactions', damaged);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  render(
    <SubscriptionProvider>
      <AppProvider>
        <Probe />
      </AppProvider>
    </SubscriptionProvider>,
  );
  await screen.findByText(/账本保护模式/);
  expect(localStorage.getItem('mcb_demo_transactions')).toBe(damaged);
});
it('26 配置云模型且无缓存时应有首次生成月报的入口', async () => {
  saveAiConfig('demo', config);
  await mount(<AiInsightCard />);
  expect(screen.getByText('提问')).toBeTruthy();
  expect(screen.queryByText('生成月度总结') || screen.queryByTitle('重新生成')).toBeTruthy();
});
it('27 本地服务仅有小规格模型时不能确认另一规格已安装', async () => {
  vi.mocked(fetch).mockResolvedValueOnce({
    ok: true,
    json: async () => ({ data: [{ id: 'sample:1b' }] }),
  } as Response);
  const status = await testConnection({
    provider: 'ollama',
    baseUrl: 'http://localhost:11434',
    model: 'sample:9b',
  });
  expect(status.ok).toBe(false);
});
it('28 先写问题再切到规则模式，提交时应按最新模式执行', async () => {
  saveAiConfig('demo', config);
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  put('transactions', [
    { ...tx, note: '模拟备注ABC', datetime: now.getFullYear() + '-' + month + '-01T12:00' },
  ]);
  await mount(
    <Layout>
      <AiInsightCard />
    </Layout>,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '本月支出多少' } });
  fireEvent.click(screen.getByText('设置中心'));
  fireEvent.click(screen.getByText('AI 解析'));
  fireEvent.click(screen.getByText('规则模式'));
  expect(read('ai_parse_mode')).toBe('rule_only');
  const settingsTitle = screen.getByRole('heading', { name: '设置中心' });
  fireEvent.click(settingsTitle.parentElement!.querySelector('button')!);
  vi.mocked(fetch).mockClear();
  await act(async () => {
    fireEvent.click(screen.getByText('提问'));
  });
  const sent = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith(config.baseUrl));
  expect({
    requests: sent.length,
    containsNote: sent.some(([, init]) => String(init?.body).includes('模拟备注ABC')),
  }).toEqual({ requests: 0, containsNote: false });
});
it('对照 A 普通单笔金额与方向正常', () => {
  expect(ruleQuickParse('午饭 12.50元', { primaryCurrency: 'CNY' }).result).toMatchObject({
    amount: 12.5,
    currency: 'CNY',
    type: 'expense',
  });
});
it('对照 B 同币转账保持总额，转出入各自变动', async () => {
  put('wallets', [
    { ...cash, balance: 100 },
    { ...myr, currency: 'CNY', balance: 0 },
  ]);
  put('transactions', [
    {
      ...tx,
      type: 'transfer',
      category: 'transfer',
      fromWalletId: 'a',
      toWalletId: 'b',
      fromAmount: 10,
      toAmount: 10,
      fromCurrency: 'CNY',
      toCurrency: 'CNY',
    },
  ]);
  await mount(<MyAssets />);
  expect(net()).toBe('¥100.00');
  expect(screen.getByText('¥90.00')).toBeTruthy();
  expect(screen.getByText('¥10.00')).toBeTruthy();
});
it('对照 C 单个页面连续添加两次可保存两笔', async () => {
  await mount(null);
  await act(async () => {
    await Promise.all([app.addTransaction(tx), app.addTransaction(tx)]);
  });
  expect((await commitBook('demo', null)).book.transactions).toHaveLength(2);
});

it('清空前核对预览版本，重复清空保留有数据的恢复点', async () => {
  put('transactions', [tx]);
  await mount(null);
  const preview = app.snapshot;
  await act(async () => {
    expect(await app.addTransaction(tx)).toBe(true);
  });
  await act(async () => {
    expect(await app.clearTransactions(preview)).toBe(false);
  });
  expect(app.transactions).toHaveLength(2);
  await act(async () => {
    expect(await app.clearTransactions()).toBe(true);
  });
  await act(async () => {
    expect(await app.clearTransactions()).toBe(false);
  });
  await act(async () => {
    expect(await app.restoreBook(null, app.snapshot!)).toBe(true);
  });
  expect(app.transactions).toHaveLength(2);
});

it('微信导入可以整组分类、撤销，取消确认时不入账', async () => {
  const view = await mount(<AiBillImportModal open onClose={() => {}} />);
  const sample = [
    [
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
    ],
    ...['LY3SHANGYICHENG', '示例商户', '示例商户', '另一商户'].map((m, i) => [
      '2026-01-02 11:20:00',
      '商户消费',
      m,
      '/',
      '支出',
      '¥10.00',
      '零钱',
      '支付成功',
      'T' + i,
      '',
      '',
    ]),
  ];
  const file = {
    name: 'sample.csv',
    arrayBuffer: async () => new TextEncoder().encode(sample.map((r) => r.join(',')).join('\n')).buffer,
  };
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [file] } });
  await screen.findByText(/按交易对方批量分类/);
  const included = () => view.container.querySelectorAll('input[type=checkbox]:checked').length;
  const pick = () =>
    fireEvent.change(screen.getByLabelText('批量分类 示例商户'), { target: { value: 'grocery' } });
  expect(included()).toBe(1);
  pick();
  expect(included()).toBe(3);
  fireEvent.click(screen.getByText(/撤销上一组分类/));
  expect(included()).toBe(1);
  pick();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(screen.getByText(/导入所选/));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('3 笔'));
  expect(app.transactions).toHaveLength(0);
  fireEvent.click(screen.getByText(/导入所选/));
  await waitFor(() => expect(app.transactions).toHaveLength(3));
  expect(app.transactions.filter((t) => t.category === 'grocery')).toHaveLength(2);
  expect(app.transactions.filter((t) => t.category === 'food')).toHaveLength(1);
});

it('周转待核对默认不入账，单独勾选也必须确认后才按支出写入', async () => {
  const view = await mount(<AiBillImportModal open onClose={() => {}} />);
  await previewBill();
  const picker = view.container.querySelector('select')!;
  fireEvent.change(picker, { target: { value: 'bridge_out' } });
  expect(screen.getByText(/导入所选/)).toBeDisabled();
  const pending = screen.getByText(/模拟午饭 · ¥10.00/).closest('label')!;
  fireEvent.click(pending.querySelector('input')!);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(screen.getByText(/导入所选/));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('周转 1 笔将计入支出'));
  expect(app.transactions).toHaveLength(0);
  fireEvent.click(screen.getByText(/导入所选/));
  await waitFor(() => expect(app.transactions).toHaveLength(1));
  expect(app.transactions[0]).toMatchObject({ category: 'bridge_out', type: 'expense', amount: 10 });
  expect(app.transactions[0].note).toContain('周转待核对');
});

it('TNG 解锁仅用于当前文件，取消导入不建钱包，确认后创建独立马币钱包', async () => {
  const bills = await import('@/lib/billImport');
  const parse = vi
    .spyOn(bills, 'parseBillFile')
    .mockRejectedValueOnce(Object.assign(new Error(), { name: 'PasswordException' }))
    .mockResolvedValueOnce({
      source: 'tng',
      rows: [
        {
          ...parseBillGrid(grid).rows[0],
          source: 'tng',
          payMethod: 'TNG eWallet',
          currency: 'MYR',
          category: 'food',
          catSource: 'rule',
        },
      ],
      warnings: [],
      skipped: 0,
    });
  const view = await mount(<AiBillImportModal open onClose={() => {}} />);
  const file = new File(['dummy'], 'test.pdf');
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [file] } });
  const input = await screen.findByLabelText(/TNG PDF 打开密码/);
  expect(input.getAttribute('type')).toBe('password');
  fireEvent.change(input, { target: { value: 'synthetic' } });
  fireEvent.click(screen.getByText('解锁并预览'));
  const button = await screen.findByText(/导入所选/);
  expect(parse).toHaveBeenLastCalledWith(file, 'synthetic');
  expect(screen.queryByLabelText(/TNG PDF 打开密码/)).toBeNull();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('RM 10.00'));
  expect(app.wallets.some((w) => w.name === 'TNG eWallet')).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(app.transactions).toHaveLength(1));
  expect(app.wallets.find((w) => w.id === app.transactions[0].walletId)).toMatchObject({
    currency: 'MYR',
    type: 'ewallet',
    name: 'TNG eWallet',
  });
  expect(app.transactions[0].currency).toBe('MYR');
  expect(app.transactions[0].walletAmount).toBeUndefined();
  expect(JSON.stringify(app.snapshot)).not.toContain('synthetic');
});

it('支付宝导入按银行卡扣款，海外和组合支付不自动入账，划转需单独选择', async () => {
  const view = await mount(<AiBillImportModal open onClose={() => {}} />);
  const lines = [
    '交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号',
    '2026-01-02 10:30,餐饮美食,餐厅,午饭,支出,36.00,工商银行储蓄卡(4321)&红包,交易成功,A',
    '2026-01-02 11:30,餐饮美食,餐厅,午饭,支出,12.00,海外支付方式,交易成功,B',
    '2026-01-02 13:30,餐饮美食,餐厅,午饭,支出,10.00,工商银行储蓄卡(4321)&余额宝,交易成功,C',
    '2026-01-02 15:30,投资理财,余额宝,转账收款到余额宝,不计收支,5.00,账户余额,交易成功,D',
  ];
  const file = {
    name: 'test.csv',
    arrayBuffer: async () => new TextEncoder().encode(lines.join('\n')).buffer,
  };
  fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [file] } });
  await screen.findByText(/导入所选.*1/);
  expect(view.container.querySelectorAll('input[type=checkbox]:disabled')).toHaveLength(2);
  fireEvent.click(screen.getByText('全选或取消划转'));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(screen.getByText(/导入所选.*2/));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('内部划转 1 笔'));
  await waitFor(() => expect(app.transactions).toHaveLength(2));
  const expense = app.transactions.find((t) => t.type === 'expense')!;
  expect(app.wallets.find((w) => w.id === expense.walletId)?.name).toBe('工商银行 (4321)');
  expect(app.transactions.filter((t) => t.type === 'transfer')).toHaveLength(1);
});
