import { useState } from 'react';
import { useApp } from '@/contexts/AppContext';
import {
  BookError,
  download,
  parseBackup,
  previousBook,
  serializeBackup,
  type Book,
  type Snapshot,
} from '@/lib/ledger';
import { toast } from 'sonner';
import { toLocalDateStr } from '@/lib/utils';

export default function BookBackup() {
  const { snapshot, restoreBook, user, language } = useApp();
  const [pending, setPending] = useState<{ data: Book; expected: Snapshot; undo: boolean }>();
  const [busy, setBusy] = useState(false);
  if (!snapshot || !user) return null;
  const zh = language === 'zh';
  const button =
    'rounded-xl bg-secondary px-3 py-2 text-sm font-medium hover:bg-secondary/70 disabled:opacity-50';
  const describe = (b: Book) =>
    [
      b.bookName || 'UniTally',
      b.currencies[0],
      b.wallets.length + (zh ? ' 个钱包' : ' wallets'),
      b.transactions.length + (zh ? ' 笔交易' : ' entries'),
      b.budgets.length + (zh ? ' 个预算' : ' budgets'),
      b.subscriptions.length + (zh ? ' 个订阅' : ' subscriptions'),
    ].join(' · ');
  async function preview(file?: File) {
    setBusy(true);
    setPending(undefined);
    try {
      const data = file ? parseBackup(await file.text()) : await previousBook(user.id);
      if (!data) throw new BookError('暂无恢复点 / No restore point');
      setPending({ data, expected: snapshot, undo: !file });
    } catch (e) {
      toast.error(
        e instanceof BookError
          ? e.message
          : zh
            ? '备份无法读取，账本未变更'
            : 'Invalid backup. No changes made.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!pending || busy) return;
    setBusy(true);
    if (await restoreBook(pending.undo ? null : pending.data, pending.expected)) {
      setPending(undefined);
      toast.success(
        zh ? '已恢复，替换前的账本保留为恢复点' : 'Restored. Previous book saved as a restore point.',
      );
    }
    setBusy(false);
  }
  return (
    <section className="glass-card space-y-3">
      <h3 className="font-semibold text-lg">{zh ? '本机账本与备份' : 'Local book & backups'}</h3>
      <p className="text-sm">{describe(snapshot.book)}</p>
      <p className="text-xs text-muted-foreground">
        {zh
          ? '账本保存在此浏览器。请定期下载完整 JSON 并妥善保存，含明文交易和备注，不含密钥。CSV 仅用于流水交换。'
          : 'Stored in this browser. Keep a private copy of the full JSON. It contains unencrypted transactions and notes, without API keys. CSV covers transactions only.'}
      </p>
      <div className="flex gap-2 flex-wrap">
        <button
          className={button}
          disabled={busy}
          onClick={() =>
            download(
              serializeBackup(snapshot.book),
              'UniTally-' + toLocalDateStr(new Date()) + '-r' + snapshot.revision + '.json',
            )
          }
        >
          {zh ? '下载完整备份' : 'Download backup'}
        </button>
        <label className={button + ' cursor-pointer'}>
          {zh ? '从 JSON 恢复' : 'Restore JSON'}
          <input
            className="hidden"
            disabled={busy}
            type="file"
            accept=".json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void preview(file);
            }}
          />
        </label>
        <button className={button} disabled={busy} onClick={() => void preview()}>
          {zh ? '查看上次清空或恢复前的账本' : 'Previous restore point'}
        </button>
        {navigator.storage?.persist && (
          <button
            className={button}
            onClick={async () => {
              const ok = await navigator.storage.persist().catch(() => false);
              toast(
                ok
                  ? zh
                    ? '已获持久存储权限，仍需定期备份'
                    : 'Persistent storage granted. Keep backups.'
                  : zh
                    ? '未获权限，请下载备份'
                    : 'Not granted. Download a backup.',
              );
            }}
          >
            {zh ? '申请持久存储' : 'Request persistent storage'}
          </button>
        )}
      </div>
      {pending && (
        <div className="p-3 space-y-2 rounded-xl bg-secondary text-sm">
          <p>
            {zh
              ? '将用以下账本替换本机全部账目，请先下载备份。仅保留最近一次恢复点。'
              : 'This replaces the entire local book. Back up first. Only one restore point is retained.'}
          </p>
          <p>{describe(pending.data)}</p>
          <button
            className="text-expense font-semibold mr-4"
            disabled={busy || pending.expected.revision !== snapshot.revision}
            onClick={apply}
          >
            {zh ? '确认替换账本' : 'Confirm replacement'}
          </button>
          <button disabled={busy} onClick={() => setPending(undefined)}>
            {zh ? '取消' : 'Cancel'}
          </button>
          {pending.expected.revision !== snapshot.revision && (
            <p>{zh ? '账本已改变，请重新预览' : 'Book changed. Preview again.'}</p>
          )}
        </div>
      )}
    </section>
  );
}
