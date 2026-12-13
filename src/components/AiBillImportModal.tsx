import { funding, fundingIssue } from '@/lib/funding';
import { walletSource, billDestination, destinationFor } from '@/lib/billWallet';
import { billLabels } from '@/lib/wechatBill';
import type { Draft } from '@/lib/ledger';
// A4 · AI 批量导入账单 Modal
// 流程：选文件 → 解析预览（规则+缓存即时分类）→ [AI 分类]（LLM 补齐未命中，写缓存）→ 勾选 → 批量入账（source: 'ai'）
// 入口：AiQuickInput 卡片底部「批量导入账单文件」
import { useRef, useState } from 'react';
import { X, Upload, Loader2, Sparkles, FileSpreadsheet } from 'lucide-react';
import { useApp } from '@/contexts/AppContext';
import { API_BASE } from '@/lib/api';
import { loadAiConfig } from '@/lib/aiConfig';
import { matchWalletByName } from '@/lib/aiParse';
import {
  orderKey,
  assignBillCategory,
  needsBillReview,
  isProvisional,
  billReviewGroups,
  parseBillFile,
  markDuplicates,
  batchCategorize,
  buildBillNote,
  type BillRow,
  type ParsedBill,
} from '@/lib/billImport';
import { STORAGE_KEYS, loadFromStorage } from '@/lib/storage';
import { toast } from 'sonner';

interface Props {
  open: boolean;
  onClose: () => void;
}

export default function AiBillImportModal({ open, onClose }: Props): JSX.Element | null {
  const {
    user,
    wallets,
    categories,
    platforms,
    primaryCurrency,
    transactions,
    addTransactions,
    language,
    t,
  } = useApp();

  const [parsing, setParsing] = useState(false);
  const [limit, setLimit] = useState(60);
  const [transferIds, setTransferIds] = useState<Set<string>>(new Set());
  const [reviewOnly, setReviewOnly] = useState(false);
  const [undoGroup, setUndoGroup] = useState<{ rows: BillRow[]; checked: Set<string> } | null>(null);
  const [parsed, setParsed] = useState<ParsedBill | null>(null);
  const [rows, setRows] = useState<BillRow[]>([]);
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [catRunning, setCatRunning] = useState(false);
  const [catProgress, setCatProgress] = useState<{ done: number; total: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [locked, setLocked] = useState<File | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!open || !user) return null;

  const tr = t.ai;
  const zh = language === 'zh';
  const service = walletSource(parsed?.source);
  const target = service ? billDestination(service, wallets) : undefined;
  const unit = service === 'tng' ? 'RM ' : '¥';
  const statement = service === 'tng' ? parsed?.balances : undefined;
  const opening = !target?.current && statement ? statement.opening : 0;
  const routed = service === 'wechat' || service === 'alipay';
  const movementOptions = (parsed?.movements ?? []).filter(
    (m) => !transactions.some((t) => t.importId === JSON.stringify([service, m.txId])),
  );
  const moves = movementOptions.filter((m) => transferIds.has(m.txId));
  const countChosen = included.size + moves.length;
  const accountName = (r: BillRow) => {
    if (!service) return '';
    if (r.walletIdOverride) return wallets.find((w) => w.id === r.walletIdOverride)?.name ?? '';
    const spec = funding(service, r.payMethod);
    return spec ? destinationFor(spec, wallets).name : fundingIssue(service, r.payMethod);
  };
  const blocked = (r: BillRow) => !!service && !r.walletIdOverride && !funding(service, r.payMethod);
  const totals = new Map<string, { n: number; expense: number; income: number }>();
  if (routed)
    for (const r of rows) {
      const name = accountName(r);
      const current = totals.get(name) ?? { n: 0, expense: 0, income: 0 };
      current.n++;
      current[r.type] += Math.round(r.amount * 100);
      totals.set(name, current);
    }
  const walletNotice = routed
    ? zh
      ? '按每笔收付款账户记账。缺少的同币种账户会在导入时创建，期初按 0 记录。'
      : 'Import by funding account. Missing accounts start at zero.'
    : target
      ? (zh ? '默认钱包 ' : 'Default wallet ') +
        target.name +
        ' · ' +
        target.currency +
        (target.ambiguous
          ? zh
            ? '（重名，请指定钱包）'
            : ' (select wallet)'
          : target.current
            ? ''
            : zh
              ? '（导入时新建，期初 ' + unit + opening.toFixed(2) + '）'
              : ' (created on import, opening ' + unit + opening.toFixed(2) + ')')
      : '';
  const options = [
    ...categories,
    ...(service ? billLabels.filter((label) => !categories.some((c) => c.id === label.id)) : []),
  ];
  const groups = billReviewGroups(rows);
  const remaining = groups.reduce((n, g) => n + g.length, 0);
  const shown = reviewOnly
    ? rows.filter((r) => (blocked(r) || needsBillReview(r)) && !r.suspiciousDup)
    : rows;
  const held = rows.filter((r) => isProvisional(r) && !r.suspiciousDup);
  const heldTotal = (type: string) =>
    (held.reduce((n, r) => n + (r.type === type ? Math.round(r.amount * 100) : 0), 0) / 100).toFixed(2);
  const fareCount = rows.filter((r) => r.category === 'fare_share').length;

  // 国际来源 → i18n 键（wechat/alipay 走专用键）
  const SOURCE_LABEL_KEYS: Partial<Record<string, string>> = {
    paypal: 'billSourcePaypal',
    venmo: 'billSourceVenmo',
    cashapp: 'billSourceCashapp',
    applecard: 'billSourceApplecard',
    revolut: 'billSourceRevolut',
    wise: 'billSourceWise',
    n26: 'billSourceN26',
    monzo: 'billSourceMonzo',
    starling: 'billSourceStarling',
    chase: 'billSourceChase',
    bofa: 'billSourceBofa',
    wellsfargo: 'billSourceWellsfargo',
    citi: 'billSourceCiti',
    paypay: 'billSourcePaypay',
    paytm: 'billSourcePaytm',
  };
  const intlLabel = parsed?.source ? SOURCE_LABEL_KEYS[parsed.source] : undefined;
  const sourceLabel =
    service === 'tng'
      ? 'TNG eWallet'
      : parsed?.source === 'wechat'
        ? tr.billSourceWechat
        : parsed?.source === 'alipay'
          ? tr.billSourceAlipay
          : intlLabel
            ? ((tr as unknown as Record<string, string>)[intlLabel] ?? tr.billSourceUnknown)
            : tr.billSourceUnknown;

  const handleFile = async (file: File | undefined, password?: string) => {
    if (!file || parsing) return;
    setParsing(true);
    setLocked(null);
    setLimit(60);
    setReviewOnly(false);
    setIncluded(new Set());
    setTransferIds(new Set());
    setUndoGroup(null);
    setParsed(null);
    setRows([]);
    try {
      const result = await parseBillFile(file, password);
      if (result.rows.length === 0 && !result.movements?.length) {
        toast.error(tr.billParseErr);
        return;
      }
      const marked = markDuplicates(result.rows, transactions, primaryCurrency); // 文件内单号去重已做 + 对既有交易同日同额同类型标疑似重复
      const source = walletSource(result.source);
      setParsed(result);
      setRows(marked);
      setIncluded(
        new Set(
          marked
            .filter(
              (r) =>
                !r.suspiciousDup &&
                !needsBillReview(r) &&
                !isProvisional(r) &&
                (!source || funding(source, r.payMethod)),
            )
            .map((r) => r.id),
        ),
      );
    } catch (err) {
      if (err && typeof err === 'object' && 'name' in err && err.name === 'PasswordException') {
        setLocked(file);
        if (password !== undefined) toast.error(zh ? 'PDF 密码不正确，请重试' : 'Incorrect PDF password');
      } else if (file.name.toLowerCase().endsWith('.pdf')) {
        toast.error(
          zh ? 'TNG 账单格式或余额校验失败，未导入' : 'Could not verify the TNG statement. No import.',
        );
      } else toast.error(tr.billParseErr);
    } finally {
      setParsing(false);
    }
  };

  const handleAiCategorize = async () => {
    if (catRunning || rows.length === 0) return;
    setUndoGroup(null);
    setCatRunning(true);
    setCatProgress(null);
    try {
      const next = await batchCategorize(rows, {
        userId: user.id,
        config: loadAiConfig(user.id),
        authToken: loadFromStorage<string | null>(STORAGE_KEYS.AUTH_TOKEN, null),
        proxyBase: API_BASE,
        onProgress: (done, total) => setCatProgress({ done, total }),
      });
      setRows(next);
      const llmCount = next.filter((r) => r.catSource === 'llm').length;
      toast.success(`${tr.billRunAi}: ${llmCount}`);
    } catch {
      toast.error(tr.billParseErr);
    } finally {
      setCatRunning(false);
      setCatProgress(null);
    }
  };

  const toggleInclude = (id: string) => {
    setIncluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const assign = (group: BillRow[], category: string) => {
    if (catRunning || importing) return;
    setUndoGroup(group.length > 1 ? { rows: group, checked: included } : null);
    const ids = new Set(group.map((r) => r.id));
    setRows((prev) => assignBillCategory(prev, ids, category));
    setIncluded((prev) => {
      const next = new Set(prev);
      for (const r of group) {
        if (!category || isProvisional({ ...r, category })) next.delete(r.id);
        else if (!r.suspiciousDup && !blocked(r) && needsBillReview(r)) next.add(r.id);
      }
      return next;
    });
  };

  const undoAssignment = () => {
    if (!undoGroup) return;
    const before = new Map(undoGroup.rows.map((r) => [r.id, r]));
    setRows((prev) =>
      prev.map((r) => {
        const old = before.get(r.id);
        return old ? { ...old, walletIdOverride: r.walletIdOverride } : r;
      }),
    );
    setIncluded((prev) => {
      const next = new Set(prev);
      for (const id of before.keys()) {
        if (undoGroup.checked.has(id)) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    setUndoGroup(null);
  };

  const setRowWallet = (id: string, walletId: string) => {
    if (!walletId && service && !funding(service, rows.find((r) => r.id === id)?.payMethod ?? ''))
      setIncluded((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, walletIdOverride: walletId } : r)));
  };

  const handleImport = async () => {
    if (importing || catRunning || parsing) return;
    const selected = rows.filter((r) => included.has(r.id));
    if (countChosen === 0 || selected.some(blocked)) return;
    if (
      service &&
      (moves.length > 0 ||
        service === 'alipay' ||
        service === 'tng' ||
        selected.length > 1 ||
        selected.some(isProvisional))
    ) {
      const cents = (type: string) =>
        (selected.reduce((n, r) => n + (r.type === type ? Math.round(r.amount * 100) : 0), 0) / 100).toFixed(
          2,
        );
      const count = selected.filter(needsBillReview).length;
      const provisional = selected.filter(isProvisional);
      const onlyOutflows = provisional.every((r) => r.category === 'loan_out' || r.category === 'bridge_out');
      const warning =
        provisional.length === 0
          ? ''
          : zh
            ? onlyOutflows
              ? '其中借出或周转 ' + provisional.length + ' 笔将计入支出，回款另核。'
              : '另选的 ' + provisional.length + ' 笔资金往来按原收支方向记账。'
            : provisional.length + ' special entries included.';
      const msg = zh
        ? '确认导入 ' +
          selected.length +
          ' 笔？支出 ' +
          unit +
          cents('expense') +
          '，收入 ' +
          unit +
          cents('income') +
          '。\n其中未确认分类 ' +
          count +
          ' 笔。' +
          warning
        : 'Import ' +
          selected.length +
          ' entries? Expenses ' +
          unit +
          cents('expense') +
          ', income ' +
          unit +
          cents('income') +
          '. ' +
          count +
          ' unconfirmed. ' +
          warning;
      const movementText = moves.length
        ? (zh
            ? '\n另含内部划转 ' + moves.length + ' 笔，共 ¥'
            : '\nInternal transfers ' + moves.length + ' · ¥') +
          (moves.reduce((s, m) => s + Math.round(m.amount * 100), 0) / 100).toFixed(2)
        : '';
      const selectedTotals = new Map<string, number>();
      if (routed)
        for (const r of selected)
          selectedTotals.set(
            accountName(r),
            (selectedTotals.get(accountName(r)) ?? 0) +
              Math.round(r.amount * 100) * (r.type === 'income' ? 1 : -1),
          );
      const summary = [...selectedTotals]
        .map(([name, v]) => name + '  ' + (v >= 0 ? '+' : '−') + '¥' + (Math.abs(v) / 100).toFixed(2))
        .join('\n');
      if (!window.confirm(msg + movementText + '\n' + walletNotice + '\n' + summary)) return;
    }
    setImporting(true);
    try {
      const batch: Draft[] = [];
      for (const row of selected) {
        const wallet =
          (row.walletIdOverride ? wallets.find((w) => w.id === row.walletIdOverride) : undefined) ??
          matchWalletByName(row.payMethod, wallets) ??
          wallets.find((w) => w.currency === (row.currency ?? primaryCurrency)) ??
          wallets[0];
        batch.push({
          importId: orderKey(row),
          billMethod: service ? row.payMethod : undefined,
          type: row.type,
          amount: row.amount,
          currency: row.currency ?? primaryCurrency,
          platformId: platforms[0]?.id ?? '',
          walletId: service ? (row.walletIdOverride ?? '') : (wallet?.id ?? wallets[0]?.id ?? ''),
          category: row.category || 'other',
          datetime: row.datetime,
          note: isProvisional(row)
            ? [buildBillNote(row), row.reason || options.find((o) => o.id === row.category)?.name].join(' ')
            : buildBillNote(row),
          source: 'ai',
          aiMeta: {
            confidence: row.confidence,
            rawInput: row.txId ? `bill:${row.txId}` : `bill:${row.merchant}`,
            corrected: row.catSource === 'manual',
          },
        });
      }
      for (const m of moves) {
        batch.push({
          type: 'transfer',
          amount: m.amount,
          currency: 'CNY',
          category: 'transfer',
          datetime: m.datetime,
          note: m.note,
          platformId: '',
          walletId: '',
          movement: m,
          importId: JSON.stringify([service, m.txId]),
        });
      }
      if (!(await addTransactions(batch, service, opening))) return;
      setParsed(null);
      setRows([]);
      setIncluded(new Set());
      toast.success(tr.billImportDone.replace('{n}', String(batch.length)));
      onClose();
    } finally {
      setImporting(false);
    }
  };

  const validCount = rows.filter((r) => !r.suspiciousDup).length;
  const dupCount = rows.length - validCount;

  const catBadge = (r: BillRow) => {
    const label =
      r.catSource === 'manual'
        ? zh
          ? '手选'
          : 'Manual'
        : r.catSource === 'rule'
          ? tr.billCatRule
          : r.catSource === 'cache'
            ? tr.billCatCache
            : r.catSource === 'llm'
              ? tr.billCatLlm
              : tr.billCatNone;
    const color =
      r.catSource === 'none' ? 'bg-secondary text-muted-foreground' : 'bg-primary/10 text-primary';
    return <span className={`text-[10px] px-1.5 py-0.5 rounded-md ${color}`}>{label}</span>;
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-6"
      onClick={onClose}
    >
      <div
        className="bg-background w-full sm:max-w-3xl max-h-[90vh] rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center justify-between p-4 border-b border-border/50">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center">
              <FileSpreadsheet className="w-4 h-4 text-primary" />
            </div>
            <h3 className="text-sm font-bold text-foreground">{tr.billTitle}</h3>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-xl hover:bg-secondary transition-colors">
            <X className="w-4.5 h-4.5 text-muted-foreground" />
          </button>
        </div>

        {/* 主体 */}
        <div className="flex-1 overflow-auto p-4 space-y-4">
          {/* 步骤 1：选文件 */}
          <button
            onClick={() => fileRef.current?.click()}
            disabled={parsing || catRunning || importing}
            className="w-full flex flex-col items-center gap-2 py-8 rounded-2xl border-2 border-dashed border-border hover:border-primary/50 hover:bg-secondary/50 transition-colors disabled:opacity-50"
          >
            {parsing ? (
              <>
                <Loader2 className="w-6 h-6 text-primary animate-spin" />
                <span className="text-sm text-muted-foreground">{tr.billParsing}</span>
              </>
            ) : (
              <>
                <Upload className="w-6 h-6 text-muted-foreground" />
                <span className="text-sm text-muted-foreground">{tr.billDropHint}</span>
              </>
            )}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv,.pdf"
            className="hidden"
            onChange={(e) => {
              void handleFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          {locked && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                const input = passwordRef.current;
                if (!input) return;
                const value = input.value;
                input.value = '';
                void handleFile(locked, value);
              }}
            >
              <label className="block text-sm">
                {zh ? 'TNG PDF 打开密码（仅在本机使用）' : 'TNG PDF password (local only)'}
                <input
                  type="password"
                  ref={passwordRef}
                  autoComplete="off"
                  required
                  autoFocus
                  className="w-full bg-secondary rounded-lg p-2"
                />
              </label>
              <button type="submit" className="rounded-lg bg-primary text-primary-foreground px-4 py-2">
                {zh ? '解锁并预览' : 'Unlock and preview'}
              </button>
            </form>
          )}
          {parsed && (
            <>
              {/* 统计条 */}
              <div className="flex items-center gap-2 flex-wrap text-xs">
                <span className="px-2 py-1 rounded-lg bg-primary/10 text-primary font-semibold">
                  {sourceLabel}
                </span>
                <span className="px-2 py-1 rounded-lg bg-secondary text-muted-foreground">
                  {tr.billValidRows}: {validCount}
                </span>
                {parsed.skipped > 0 && (
                  <span className="px-2 py-1 rounded-lg bg-secondary text-muted-foreground">
                    {tr.billSkipped}: {parsed.skipped}
                  </span>
                )}
                {dupCount > 0 && (
                  <span className="px-2 py-1 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
                    {tr.billDup}: {dupCount}
                  </span>
                )}
              </div>

              {service && (
                <div className="text-sm text-primary">
                  {walletNotice}
                  {routed && (
                    <details open className="text-xs mt-2 text-foreground">
                      <summary className="cursor-pointer">
                        {zh ? '账户分布（全部预览，未扣除疑似重复）' : 'Funding accounts · all rows'}
                      </summary>
                      {[...totals].map(([name, t]) => (
                        <div className="flex justify-between gap-2 py-1" key={name}>
                          <span>
                            {name} · {t.n}
                          </span>
                          <span>
                            +¥{(t.income / 100).toFixed(2)} / −¥{(t.expense / 100).toFixed(2)}
                          </span>
                        </div>
                      ))}
                      {rows.some(blocked) && (
                        <p>
                          {zh
                            ? '海外、混合或不明来源默认不导入。已在其他平台记账的付款请勿重复勾选。'
                            : 'Unclear funding is excluded. Avoid counting payments from another statement twice.'}
                        </p>
                      )}
                    </details>
                  )}
                  {movementOptions.length > 0 && (
                    <details className="text-xs text-foreground mt-2">
                      <summary className="cursor-pointer">
                        {zh ? '内部划转（不计收支，默认不勾选）' : 'Internal transfers · unchecked'}{' '}
                        {moves.length} / {movementOptions.length}
                      </summary>
                      <button
                        type="button"
                        className="py-2 text-primary"
                        onClick={() =>
                          setTransferIds(
                            new Set(
                              moves.length === movementOptions.length
                                ? []
                                : movementOptions.map((m) => m.txId),
                            ),
                          )
                        }
                      >
                        {zh ? '全选或取消划转' : 'Select or clear transfers'}
                      </button>
                      <div className="max-h-48 overflow-auto">
                        {movementOptions.map((m) => (
                          <label key={m.txId} className="flex gap-2 py-1">
                            <input
                              type="checkbox"
                              checked={transferIds.has(m.txId)}
                              disabled={importing || catRunning}
                              onChange={() =>
                                setTransferIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(m.txId)) next.delete(m.txId);
                                  else next.add(m.txId);
                                  return next;
                                })
                              }
                            />
                            {m.datetime.slice(0, 10)} · {m.from.name} → {m.to.name} · ¥{m.amount.toFixed(2)}
                          </label>
                        ))}
                      </div>
                    </details>
                  )}
                  {statement && (
                    <p className="text-xs">
                      {zh ? '账单期初' : 'Opening'} RM {statement.opening.toFixed(2)} ·{' '}
                      {zh ? '账单期末' : 'Closing'} RM {statement.closing.toFixed(2)}
                      {included.size !== rows.length &&
                        (zh
                          ? ' · 当前只导入所选流水，钱包余额可能与账单不同。'
                          : ' · Partial selection may differ from closing balance.')}
                    </p>
                  )}
                  {service === 'tng' && (
                    <p className="text-xs text-muted-foreground">
                      {zh
                        ? '仅导入 2025 年 1 月 1 日起的记录。账单只列日期，时间显示 00:00。'
                        : 'From 1 Jan 2025. Time not supplied, displayed as 00:00.'}
                    </p>
                  )}
                </div>
              )}
              {service && (
                <div className="rounded-xl bg-secondary/60 p-3 space-y-2 text-xs">
                  <p>
                    {zh ? '按全名推定的车费转账' : 'Name-based fare shares'} {fareCount} ·{' '}
                    {zh ? '待确认' : 'Review'} {remaining} · {zh ? '分组' : 'Groups'} {groups.length}
                  </p>
                  <p className="text-muted-foreground">
                    {zh
                      ? '待确认项默认不勾选。选一次类别即可勾选本组，AI 建议仍需确认。退款保留原收支方向。'
                      : 'Review rows start unchecked. Pick a category to include a group. AI suggestions require confirmation. Refunds retain their original direction.'}
                  </p>
                  {held.length > 0 && (
                    <div className="rounded-lg bg-amber-500/10 p-3 space-y-2">
                      <p>
                        {zh ? '资金往来单列' : 'Held separately'} · {held.length} · +{unit}
                        {heldTotal('income')} / −{unit}
                        {heldTotal('expense')}
                      </p>
                      <p>
                        {zh
                          ? '借出、回款、充值及冲正默认暂不入账。勾选后按原收支方向记账。'
                          : 'Unchecked by default. Selected rows retain their original direction.'}
                      </p>
                      {held.map((r) => (
                        <label key={r.id} className="flex gap-2 items-center">
                          <input
                            type="checkbox"
                            disabled={catRunning || importing || blocked(r)}
                            checked={included.has(r.id)}
                            onChange={() => toggleInclude(r.id)}
                          />
                          <span>
                            {r.datetime.slice(0, 10)} · {r.merchant} · {unit}
                            {r.amount.toFixed(2)} · {options.find((o) => o.id === r.category)?.name}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                  {undoGroup && (
                    <button
                      type="button"
                      className="text-primary font-semibold"
                      onClick={undoAssignment}
                      disabled={catRunning || importing}
                    >
                      {zh ? '撤销上一组分类' : 'Undo group assignment'} · {undoGroup.rows[0].merchant} (
                      {undoGroup.rows.length})
                    </button>
                  )}
                  <details>
                    <summary className="cursor-pointer font-semibold text-primary">
                      {zh ? '按交易对方批量分类' : 'Categorize by counterparty'} ({groups.length})
                    </summary>
                    <div className="max-h-64 overflow-y-auto">
                      {groups.map((group) => {
                        const first = group[0];
                        const sum = group.reduce((n, r) => n + Math.round(r.amount * 100), 0) / 100;
                        return (
                          <div
                            className="flex items-center gap-2 py-2 border-b border-border/50"
                            key={first.id}
                          >
                            <div className="flex-1 min-w-0 break-words">
                              {first.merchant || first.item || first.id}{' '}
                              {zh && first.kind ? ' · ' + first.kind : ''}
                              <div className="text-muted-foreground">
                                {group.length} {zh ? '笔' : 'rows'} · {first.type === 'income' ? '+' : '-'}
                                {unit}
                                {sum.toFixed(2)} {zh ? first.reason : ''}
                              </div>
                            </div>
                            <select
                              aria-label={(zh ? '批量分类 ' : 'Group ') + first.merchant}
                              value=""
                              disabled={catRunning || importing}
                              className="max-w-32 bg-background rounded-lg p-2"
                              onChange={(e) => assign(group, e.target.value)}
                            >
                              <option value="" disabled>
                                {zh ? '选择并勾选' : 'Select & include'}
                              </option>
                              {options.map((c) => (
                                <option value={c.id} key={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                  <button
                    className="text-primary font-semibold"
                    onClick={() => {
                      setReviewOnly(!reviewOnly);
                      setLimit(60);
                    }}
                  >
                    {reviewOnly ? (zh ? '查看全部' : 'Show all') : zh ? '只看待确认' : 'Show pending only'}
                  </button>
                </div>
              )}
              {/* AI 分类按钮 */}
              <button
                onClick={() => void handleAiCategorize()}
                disabled={catRunning || importing}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-secondary text-sm font-semibold text-foreground hover:bg-secondary/80 transition-colors disabled:opacity-50"
              >
                {catRunning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-primary" />
                    {tr.billAiRunning}
                    {catProgress && ` (${catProgress.done}/${catProgress.total})`}
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4 text-primary" />
                    {tr.billRunAi}
                  </>
                )}
              </button>

              {/* 预览列表 */}
              <div className="space-y-1.5">
                {shown.slice(0, limit).map((row) => {
                  return (
                    <div
                      key={row.id}
                      className={`flex items-center gap-2 p-2.5 rounded-xl border text-sm ${
                        row.suspiciousDup ? 'border-amber-500/30 bg-amber-500/5' : 'border-border/60'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={blocked(row) || importing || catRunning}
                        checked={included.has(row.id)}
                        onChange={() => toggleInclude(row.id)}
                        className="accent-primary flex-shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-foreground truncate">
                            {buildBillNote(row) || '-'}
                          </span>
                          {catBadge(row)}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {row.source === 'tng'
                            ? row.datetime.slice(0, 10) + ' · PDF p.' + row.statementPage
                            : row.datetime.replace('T', ' ')}{' '}
                          · {row.payMethod || '-'}
                          {zh && row.reason ? ' · ' + row.reason : ''}
                          {row.suspiciousDup ? ` · ⚠ ${tr.billDup}` : ''}
                        </div>
                      </div>
                      <select
                        value={row.category}
                        disabled={catRunning || importing}
                        onChange={(e) => assign([row], e.target.value)}
                        className="flex-shrink-0 max-w-[7.5rem] text-xs bg-secondary rounded-lg px-2 py-1.5 text-foreground outline-none"
                      >
                        <option value="">{tr.billCatNone}</option>
                        {options.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <select
                        disabled={catRunning || importing}
                        aria-label={zh ? '选择同币种钱包' : 'Choose wallet'}
                        value={row.walletIdOverride ?? ''}
                        onChange={(e) => setRowWallet(row.id, e.target.value)}
                        className="flex-shrink-0 max-w-[7.5rem] text-xs bg-secondary rounded-lg px-2 py-1.5 text-foreground outline-none"
                      >
                        <option value="">
                          {target
                            ? accountName({ ...row, walletIdOverride: undefined })
                            : matchWalletByName(row.payMethod, wallets)?.name ||
                              wallets.find((w) => w.currency === (row.currency ?? primaryCurrency))?.name ||
                              wallets[0]?.name ||
                              '-'}
                        </option>
                        {wallets
                          .filter((w) => !target || w.currency === target.currency)
                          .map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.name}
                            </option>
                          ))}
                      </select>
                      <span
                        className={`flex-shrink-0 font-semibold text-right ${row.type === 'income' ? 'text-income' : 'text-foreground'}`}
                      >
                        {row.type === 'income' ? '+' : '-'}
                        {row.amount.toFixed(2)} {row.currency ?? primaryCurrency}
                      </span>
                    </div>
                  );
                })}
                {shown.length > limit && (
                  <button
                    className="text-sm text-primary w-full py-2"
                    onClick={() => setLimit((n) => n + 60)}
                  >
                    {zh ? '显示更多' : 'Show more'} ({limit}/{shown.length})
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {/* 底部 */}
        {(rows.length > 0 || movementOptions.length > 0) && (
          <div className="p-4 border-t border-border/50">
            <button
              onClick={handleImport}
              disabled={importing || catRunning || parsing || countChosen === 0}
              className="w-full py-3 rounded-xl bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-50 transition-opacity"
            >
              {importing ? <Loader2 className="w-4 h-4 animate-spin inline mr-2" /> : null}
              {tr.billImportBtn} ({countChosen})
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
