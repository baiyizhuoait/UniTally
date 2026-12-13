import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { BookError, commitBook, emptyBook, type Snapshot, type Change, type Mode } from '@/lib/ledger';

const initial = emptyBook();
export function useLedger(uid: string | undefined, zh: boolean) {
  const [state, setState] = useState<{ uid: string; value?: Snapshot; error?: string }>();
  const channel = useRef<BroadcastChannel>();
  const current = useRef<string>();
  const value = state?.uid === uid ? state?.value : undefined;
  const receive = useCallback((owner: string, next: Snapshot) => {
    if (current.current !== owner) return;
    setState((old) =>
      old?.uid === owner && old.value && old.value.revision >= next.revision
        ? old
        : { uid: owner, value: next },
    );
  }, []);
  useEffect(() => {
    if (!uid) {
      setState(undefined);
      return;
    }
    current.current = uid;
    let active = true;
    const refresh = () => {
      void commitBook(uid, null)
        .then((next) => {
          if (active) receive(uid, next);
        })
        .catch((error) => {
          if (active)
            setState({
              uid,
              error:
                error instanceof BookError ? error.message : '无法读取本机账本 / Local database unavailable',
            });
        });
    };
    let bc: BroadcastChannel | undefined;
    try {
      if (typeof BroadcastChannel !== 'undefined') bc = new BroadcastChannel('unitally:' + uid);
    } catch {
      /* Focus refresh still works with messaging disabled. */
    }
    channel.current = bc;
    if (bc) bc.onmessage = refresh;
    window.addEventListener('focus', refresh);
    refresh();
    return () => {
      active = false;
      current.current = undefined;
      bc?.close();
      window.removeEventListener('focus', refresh);
    };
  }, [uid, receive]);
  const save = useCallback(
    async (change: Change, mode: Mode = 'edit', expected = value) => {
      if (!uid || !expected || current.current !== uid) return false;
      try {
        const next = await commitBook(uid, expected, change, mode);
        receive(uid, next);
        try {
          if (current.current === uid) channel.current?.postMessage(next.revision);
        } catch {
          /* A notification failure cannot undo a committed write. */
        }
        return true;
      } catch (err) {
        toast.error(
          err instanceof BookError
            ? err.message
            : zh
              ? '未保存，请检查本机存储空间并重试'
              : 'Not saved. Check device storage and retry.',
        );
        if (err instanceof BookError)
          void commitBook(uid, null)
            .then((next) => receive(uid, next))
            .catch(() => undefined);
        return false;
      }
    },
    [uid, value, zh, receive],
  );
  return {
    save,
    value,
    book: value?.book ?? initial,
    loading: !!uid && state?.uid !== uid,
    error: state?.uid === uid ? state?.error : undefined,
  };
}
