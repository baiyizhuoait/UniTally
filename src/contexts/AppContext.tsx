import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type {
  Transaction,
  Wallet,
  Category,
  Platform,
  ThemeMode,
  User,
  Budget,
  Subscription,
  UIStyle,
} from '@/types';
import { STORAGE_KEYS, loadFromStorage, saveToStorage } from '@/lib/storage';
import { routeBill, type BillWallet } from '@/lib/billWallet';
import { useLedger } from '@/hooks/useLedger';
import {
  createFromBackup,
  parseBackup,
  appendRows,
  BookError,
  makeId,
  download,
  rawRecovery,
  type Book,
  type Draft,
  type Snapshot,
} from '@/lib/ledger';
import { getHistoricalRate } from '@/lib/exchangeRates';
import { toast } from 'sonner';
import { DEFAULT_CATEGORIES, DEFAULT_PLATFORMS } from '@/lib/defaults';
import { fetchLatestRate } from '@/lib/exchangeRates';
import { authService } from '@/lib/auth';
import { translations, type Language } from '@/lib/i18n';
import { useSubscription } from '@/contexts/SubscriptionContext';

// ===== TODO(TEMP): 临时免登录直入（体验 AI 功能用）。恢复登录时把 DEV_BYPASS_AUTH 改回 false 即可 =====
const DEV_BYPASS_AUTH = true;
const DEV_DEMO_USER: User = {
  id: 'demo',
  email: 'demo@local.dev',
  name: 'Demo',
  provider: 'email',
  createdAt: 0,
};
// ===== END TODO(TEMP) =====

interface AppContextType {
  user: User | null;
  isAuthenticated: boolean;
  authLoading: boolean;
  transactions: Transaction[];
  wallets: Wallet[];
  categories: Category[];
  platforms: Platform[];
  budgets: Budget[];
  subscriptions: Subscription[];
  theme: ThemeMode;
  themeColor: string;
  uiStyle: UIStyle;
  language: Language;
  avatar: string | null;
  setupCompleted: boolean;
  bookName: string;
  currencies: string[];
  primaryCurrency: string;
  secondaryCurrency: string;
  latestRate: number;
  rateLoading: boolean;
  t: (typeof translations)[Language];
  snapshot?: Snapshot;
  restoreBook: (book: Book | null, expected: Snapshot) => Promise<boolean>;
  finishSetup: (wallets: Omit<Wallet, 'id'>[], avatar: string | null, bookName: string) => Promise<boolean>;
  addTransactions: (rows: Draft[], destination?: BillWallet, opening?: number) => Promise<boolean>;
  isPremium: boolean;

  login: (email: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  register: (email: string, password: string, name: string) => Promise<void>;
  logout: () => void;

  addTransaction: (t: Omit<Transaction, 'id' | 'createdAt'>) => Promise<boolean>;
  updateTransaction: (t: Transaction, original?: Transaction) => Promise<boolean>;
  deleteTransaction: (id: string) => Promise<boolean>;
  clearTransactions: (expected?: Snapshot) => Promise<boolean>;

  addWallet: (w: Omit<Wallet, 'id'>) => Promise<boolean>;
  updateWallet: (w: Wallet, original?: Wallet) => Promise<boolean>;
  deleteWallet: (id: string) => Promise<boolean>;
  reorderWallets: (wallets: Wallet[]) => Promise<boolean>;

  addCategory: (c: Omit<Category, 'id'>) => Promise<boolean>;
  updateCategory: (c: Category) => Promise<boolean>;
  deleteCategory: (id: string) => Promise<boolean>;
  reorderCategories: (cats: Category[]) => Promise<boolean>;
  resetCategories: () => Promise<boolean>;

  addPlatform: (p: Omit<Platform, 'id'>) => Promise<boolean>;
  updatePlatform: (p: Platform) => Promise<boolean>;
  deletePlatform: (id: string) => Promise<boolean>;
  resetPlatforms: () => Promise<boolean>;

  addBudget: (b: Omit<Budget, 'id' | 'createdAt'>) => Promise<boolean>;
  updateBudget: (b: Budget, original?: Budget) => Promise<boolean>;
  deleteBudget: (id: string) => Promise<boolean>;

  addSubscription: (s: Omit<Subscription, 'id' | 'createdAt'>) => Promise<boolean>;
  updateSubscription: (s: Subscription, original?: Subscription) => Promise<boolean>;
  deleteSubscription: (id: string) => Promise<boolean>;

  setTheme: (t: ThemeMode) => void;
  setThemeColor: (c: string) => void;
  setUIStyle: (s: UIStyle) => void;
  setLanguage: (l: Language) => void;
  setAvatar: (a: string | null) => void;
  setSetupCompleted: (v: boolean) => void;
  setBookName: (n: string) => void;
  setCurrencies: (c: string[]) => void;
  addCurrency: (c: string) => Promise<boolean>;
  removeCurrency: (c: string) => Promise<boolean>;
  setPrimaryCurrency: (c: string) => Promise<boolean>;
  refreshRates: (from?: string, to?: string) => Promise<void>;
}

const AppContext = createContext<AppContextType | null>(null);

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}

function replaceRow<T extends { id: string }>(list: T[], item: T, original?: T) {
  const index = list.findIndex((v) => v.id === item.id);
  if (index < 0 || (original && JSON.stringify(original) !== JSON.stringify(list[index])))
    throw new BookError('该记录已更新，请关闭后重新编辑 / Record changed. Reopen to edit.');
  list[index] = item;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const subscription = useSubscription();
  const isPremium = subscription.isPremium;

  const [user, setUser] = useState<User | null>(() =>
    DEV_BYPASS_AUTH ? DEV_DEMO_USER : loadFromStorage(STORAGE_KEYS.USER, null),
  );
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() =>
    DEV_BYPASS_AUTH ? true : authService.isAuthenticated(),
  );
  const [authLoading, setAuthLoading] = useState<boolean>(true);

  const [theme, setThemeState] = useState<ThemeMode>(() => loadFromStorage(STORAGE_KEYS.THEME, 'light'));
  const [themeColor, setThemeColorState] = useState<string>(() =>
    loadFromStorage(STORAGE_KEYS.THEME_COLOR, 'blue'),
  );
  const [uiStyle, setUIStyleState] = useState<UIStyle>(() =>
    loadFromStorage(STORAGE_KEYS.UI_STYLE, 'default'),
  );
  const [language, setLanguageState] = useState<Language>(() => loadFromStorage(STORAGE_KEYS.LANGUAGE, 'zh'));
  const {
    book,
    save,
    value: snapshot,
    loading: ledgerLoading,
    error,
  } = useLedger(user?.id, language === 'zh');
  const {
    transactions,
    wallets,
    categories,
    platforms,
    budgets,
    subscriptions,
    avatar,
    setupCompleted,
    bookName,
    currencies,
  } = book;
  const [latestRate, setLatestRate] = useState(NaN);
  const [rateLoading, setRateLoading] = useState(false);

  const t = translations[language];

  const primaryCurrency = currencies[0] || 'CNY';
  const secondaryCurrency = currencies[1] || 'MYR';

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.THEME, theme);
  }, [theme]);
  useEffect(() => {
    saveToStorage(STORAGE_KEYS.THEME_COLOR, themeColor);
  }, [themeColor]);
  useEffect(() => {
    saveToStorage(STORAGE_KEYS.UI_STYLE, uiStyle);
  }, [uiStyle]);
  useEffect(() => {
    saveToStorage(STORAGE_KEYS.LANGUAGE, language);
  }, [language]);
  useEffect(() => {
    const initAuth = async () => {
      if (DEV_BYPASS_AUTH) {
        // TODO(TEMP): 免登录直入时跳过 Firebase/后端鉴权初始化
        setAuthLoading(false);
        return;
      }
      setAuthLoading(true);
      try {
        const currentUser = authService.getCurrentUser();
        setUser(currentUser);
        setIsAuthenticated(authService.isAuthenticated());
      } catch (error) {
        console.error('Auth initialization error:', error);
      } finally {
        setAuthLoading(false);
      }
    };

    initAuth();
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    if (themeColor === 'blue') {
      document.documentElement.removeAttribute('data-theme-color');
    } else {
      document.documentElement.setAttribute('data-theme-color', themeColor);
    }
  }, [themeColor]);

  useEffect(() => {
    if (uiStyle === 'default') {
      document.documentElement.removeAttribute('data-ui-style');
    } else {
      document.documentElement.setAttribute('data-ui-style', uiStyle);
    }
  }, [uiStyle]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const refreshRates = useCallback(
    async (from?: string, to?: string) => {
      const fromCurrency = from || primaryCurrency;
      const toCurrency = to || secondaryCurrency;
      if (fromCurrency === toCurrency) {
        setLatestRate(1);
        return;
      }
      setRateLoading(true);
      try {
        const rate = await fetchLatestRate(fromCurrency, toCurrency);
        setLatestRate(rate);
      } catch (error) {
        console.warn('Failed to refresh exchange rates:', error);
      }
      setRateLoading(false);
    },
    [primaryCurrency, secondaryCurrency],
  );

  const ledgerReady = !!snapshot;
  useEffect(() => {
    if (ledgerReady) void refreshRates();
  }, [refreshRates, ledgerReady]);

  const withAmount = (row: Draft, b: Book): Draft => {
    const wallet = b.wallets.find((w) => w.id === row.walletId);
    if (!wallet || row.type === 'transfer' || row.currency === wallet.currency)
      return { ...row, walletAmount: undefined };
    if (row.walletAmount !== undefined) return row;
    const rate = getHistoricalRate(row.currency, wallet.currency, row.datetime.slice(0, 10));
    if (!Number.isFinite(rate))
      throw new BookError('缺少汇率，请联网更新或选择同币种钱包 / Missing rate. Choose a matching wallet.');
    return { ...row, walletAmount: Number((row.amount * rate).toFixed(8)) };
  };
  const addTransactions = (rows: Draft[], destination?: BillWallet, opening?: number) =>
    save(
      (b) =>
        appendRows(
          b,
          destination ? routeBill(b, destination, rows, opening) : rows.map((r) => withAmount(r, b)),
        ),
      'append',
    );
  const addTransaction: AppContextType['addTransaction'] = (row) =>
    addTransactions([{ ...row, id: makeId(), createdAt: Date.now() }]);
  const updateTransaction: AppContextType['updateTransaction'] = (t, old) =>
    save((b) => {
      const unchanged =
        old &&
        ['amount', 'currency', 'walletId', 'datetime', 'type'].every(
          (k) => t[k as keyof Transaction] === old[k as keyof Transaction],
        );
      const updated = withAmount(
        { ...t, walletAmount: unchanged ? old.walletAmount : undefined },
        b,
      ) as Transaction;
      replaceRow(b.transactions, updated, old);
    });
  const deleteTransaction = (id: string) =>
    save((b) => {
      b.transactions = b.transactions.filter((t) => t.id !== id);
    });
  const clearTransactions = (expected = snapshot) =>
    save(
      (b) => {
        if (!b.transactions.length) throw new BookError('没有可清空的交易 / No transactions to clear');
        b.transactions = [];
      },
      'replace',
      expected,
    );
  const restoreBook: AppContextType['restoreBook'] = (data, expected) =>
    save(
      (b) => {
        if (data) Object.assign(b, data);
      },
      data ? 'replace' : 'undo',
      expected,
    );
  const finishSetup: AppContextType['finishSetup'] = (items, image, name) =>
    save((b) => {
      if (b.setupCompleted) throw new BookError('已设置 / Already set up');
      b.bookName = name;
      b.avatar = image;
      b.currencies = items.map((w) => w.currency);
      b.wallets.push(...items.map((w) => ({ ...w, id: makeId() })));
      b.setupCompleted = true;
    });
  const addWallet: AppContextType['addWallet'] = (w) =>
    save((b) => {
      b.wallets.push({ ...w, id: makeId() });
    });
  const inUse = (b: Book, id: string) =>
    b.transactions.some((t) => t.walletId === id || t.toWalletId === id || t.fromWalletId === id);
  const updateWallet: AppContextType['updateWallet'] = (w, original) =>
    save((b) => {
      if (inUse(b, w.id) && b.wallets.find((x) => x.id === w.id)?.currency !== w.currency)
        throw new BookError('已有流水的钱包不能更改币种 / Currency locked by transactions');
      replaceRow(b.wallets, w, original);
    });
  const deleteWallet = (id: string) =>
    save((b) => {
      if (b.wallets.length <= 1 || inUse(b, id))
        throw new BookError('请保留最后一个钱包及有关联流水的钱包 / Last or linked wallet cannot be deleted');
      b.wallets = b.wallets.filter((w) => w.id !== id);
    });
  const reorderWallets = (items: Wallet[]) =>
    save((b) => {
      b.wallets = items;
    });
  const addCategory: AppContextType['addCategory'] = (c) =>
    save((b) => {
      b.categories.push({ ...c, id: makeId() });
    });
  const updateCategory = (c: Category) => save((b) => replaceRow(b.categories, c));
  const deleteCategory = (id: string) =>
    save((b) => {
      if (id === 'transfer') return;
      b.categories = b.categories.filter((c) => c.id !== id);
      if (DEFAULT_CATEGORIES.some((c) => c.id === id) && !b.deleted.includes(id)) b.deleted.push(id);
    });
  const reorderCategories = (items: Category[]) =>
    save((b) => {
      b.categories = items;
    });
  const resetCategories = () =>
    save((b) => {
      b.categories = DEFAULT_CATEGORIES;
      b.deleted = [];
    });
  const addPlatform: AppContextType['addPlatform'] = (p) =>
    save((b) => {
      b.platforms.push({ ...p, id: makeId() });
    });
  const updatePlatform = (p: Platform) => save((b) => replaceRow(b.platforms, p));
  const deletePlatform = (id: string) =>
    save((b) => {
      if (b.platforms.length <= 1) throw new BookError('请保留一个平台 / Keep one platform');
      b.platforms = b.platforms.filter((p) => p.id !== id);
    });
  const resetPlatforms = () =>
    save((b) => {
      b.platforms = DEFAULT_PLATFORMS;
    });
  const addBudget: AppContextType['addBudget'] = (item) =>
    save((b) => {
      b.budgets.push({
        ...item,
        currency: item.currency ?? b.currencies[0],
        id: makeId(),
        createdAt: Date.now(),
      });
    });
  const updateBudget = (item: Budget, original?: Budget) =>
    save((b) => replaceRow(b.budgets, item, original));
  const deleteBudget = (id: string) =>
    save((b) => {
      b.budgets = b.budgets.filter((x) => x.id !== id);
    });
  const addSubscription: AppContextType['addSubscription'] = (item) =>
    save((b) => {
      b.subscriptions.push({ ...item, id: makeId(), createdAt: Date.now() });
    });
  const updateSubscription = (item: Subscription, original?: Subscription) =>
    save((b) => replaceRow(b.subscriptions, item, original));
  const deleteSubscription = (id: string) =>
    save((b) => {
      b.subscriptions = b.subscriptions.filter((x) => x.id !== id);
    });

  const login = useCallback(async (email: string, password: string) => {
    setAuthLoading(true);
    try {
      const { user } = await authService.login(email, password);
      setUser(user);
      setIsAuthenticated(true);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const loginWithGoogle = useCallback(async () => {
    setAuthLoading(true);
    try {
      const { user } = await authService.loginWithGoogle();
      setUser(user);
      setIsAuthenticated(true);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const register = useCallback(async (email: string, password: string, name: string) => {
    setAuthLoading(true);
    try {
      const { user } = await authService.register(email, password, name);
      setUser(user);
      setIsAuthenticated(true);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const logout = useCallback(() => {
    authService.logout();
    setUser(null);
    setIsAuthenticated(false);
  }, []);

  const setTheme = useCallback((t: ThemeMode) => setThemeState(t), []);
  const setThemeColor = useCallback((c: string) => setThemeColorState(c), []);
  const setUIStyle = useCallback((s: UIStyle) => setUIStyleState(s), []);
  const setLanguage = useCallback((l: Language) => setLanguageState(l), []);
  const setAvatar = (v: string | null) =>
    save((b) => {
      b.avatar = v;
    });
  const setSetupCompleted = (v: boolean) =>
    save((b) => {
      b.setupCompleted = v;
    });
  const setBookName = (v: string) =>
    save((b) => {
      b.bookName = v;
    });
  const setCurrencies = (v: string[]) =>
    save((b) => {
      b.currencies = v;
    });
  const addCurrency = (v: string) =>
    save((b) => {
      if (!b.currencies.includes(v)) b.currencies.push(v);
    });
  const removeCurrency = (v: string) =>
    save((b) => {
      if (b.currencies.length <= 2 || v === b.currencies[0])
        throw new BookError('请保留主币种和副币种 / Keep both currencies');
      b.currencies = b.currencies.filter((c) => c !== v);
    });
  const setPrimaryCurrency = (v: string) =>
    save((b) => {
      b.currencies = [v, ...b.currencies.filter((c) => c !== v)];
    });

  if (error && user)
    return (
      <main className="mx-auto max-w-lg p-8 space-y-4">
        <h1 className="font-bold text-xl">账本保护模式 · Recovery</h1>
        <p>{error}</p>
        <p>
          已停止写入，请勿清除站点数据。请先导出原始记录。 / Writes paused. Keep site data and export a
          recovery copy.
        </p>
        <button
          className="underline"
          onClick={async () => {
            try {
              download(JSON.stringify(await rawRecovery(user.id)), 'UniTally-recovery.json');
            } catch {
              toast.error('导出失败 / Export failed');
            }
          }}
        >
          导出原始记录 / Export raw data
        </button>
        <label className="block underline cursor-pointer">
          从完整 JSON 备份重建缺失账本 / Rebuild missing book
          <input
            className="hidden"
            type="file"
            accept=".json"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              try {
                const data = parseBackup(await file.text());
                if (
                  !window.confirm(
                    '确认从备份恢复？原始记录保留。 / Restore backup? ' +
                      data.transactions.length +
                      ' entries',
                  )
                )
                  return;
                await createFromBackup(user.id, data);
                window.location.reload();
              } catch {
                toast.error('无法恢复，请检查备份或已有账本。未覆盖任何记录。 / No records overwritten.');
              }
            }}
          />
        </label>
        <button className="block underline" onClick={() => window.location.reload()}>
          重试 / Retry
        </button>
      </main>
    );
  return (
    <AppContext.Provider
      value={{
        user,
        isAuthenticated,
        authLoading: authLoading || ledgerLoading,
        snapshot,
        restoreBook,
        finishSetup,
        addTransactions,
        transactions,
        wallets,
        categories,
        platforms,
        budgets,
        subscriptions,
        theme,
        themeColor,
        uiStyle,
        language,
        avatar,
        setupCompleted,
        bookName,
        currencies,
        primaryCurrency,
        secondaryCurrency,
        latestRate,
        rateLoading,
        t,
        isPremium,
        login,
        loginWithGoogle,
        register,
        logout,
        addTransaction,
        updateTransaction,
        deleteTransaction,
        clearTransactions,
        addWallet,
        updateWallet,
        deleteWallet,
        reorderWallets,
        addCategory,
        updateCategory,
        deleteCategory,
        reorderCategories,
        resetCategories,
        addPlatform,
        updatePlatform,
        deletePlatform,
        resetPlatforms,
        addBudget,
        updateBudget,
        deleteBudget,
        addSubscription,
        updateSubscription,
        deleteSubscription,
        setTheme,
        setThemeColor,
        setUIStyle,
        setLanguage,
        setAvatar,
        setSetupCompleted,
        setBookName,
        setCurrencies,
        addCurrency,
        removeCurrency,
        setPrimaryCurrency,
        refreshRates,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}
