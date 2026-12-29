import { useRef, useState, useEffect } from "react";
import {
  type Account,
  authorize,
  expired,
  forget,
  read,
  store,
  clear,
  sandbox,
  syncDrive,
} from "./drive";
import { type Doc, empty, heads } from "./model";
const message = (e: unknown) =>
  e instanceof Error ? e.message : "保存できませんでした。";
export function useSession() {
  const [user, setUser] = useState<Account>(),
    [doc, setDoc] = useState(empty),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [ready, setReady] = useState(false),
    [syncing, setSyncing] = useState(false);
  const current = useRef(doc),
    owner = useRef<Account | undefined>(undefined),
    release = useRef<() => void>(() => {}),
    saving = useRef(false),
    running = useRef(false),
    timer = useRef(0);
  const publish = (d: Doc) => {
    current.current = d;
    setDoc(d);
  };
  async function acquire(u: Account) {
    if (!navigator.locks)
      throw Error("安全に保存するには Web Locks 対応のブラウザが必要です。");
    await new Promise<void>((resolve, reject) => {
      navigator.locks
        .request(
          "goma:" + import.meta.env.BASE_URL + u.sub,
          { ifAvailable: true },
          async (lock) => {
            if (!lock) {
              reject(
                Error(
                  "別のタブで goma を開いています。そちらを閉じてから再試行してください。",
                ),
              );
              return;
            }
            await new Promise<void>((unlock) => {
              release.current = unlock;
              resolve();
            });
          },
        )
        .catch(reject);
    });
    owner.current = u;
  }
  const loaded = useRef(false);
  function releaseSession() {
    clearTimeout(timer.current);
    release.current();
    owner.current = undefined;
    loaded.current = false;
    forget();
    publish(empty());
  }
  async function login(drive = false) {
    if (saving.current || running.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const u = await authorize(user, drive);
      setUser(u);
      if (!drive) return;
      if (!owner.current) await acquire(u);
      const saved = ready ? current.current : await read(u);
      publish(saved);
      saving.current = false;
      await sync();
      if (!ready && !loaded.current) releaseSession();
    } catch (e) {
      if (!ready) releaseSession();
      setError(message(e));
    } finally {
      setBusy(false);
      saving.current = false;
    }
  }
  function schedule() {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void sync(), 600);
  }
  async function sync(purge?: string) {
    const u = owner.current;
    if (!u || running.current || saving.current) return;
    if (!sandbox && !navigator.onLine) {
      setError("オフラインです。接続後に再試行します。");
      return;
    }
    if (purge) {
      saving.current = true;
      setBusy(true);
    }
    running.current = true;
    setSyncing(true);
    setError("");
    try {
      const base = current.current,
        result = await syncDrive(u, base, purge);
      // Local edits made during a network request must survive the acknowledgement.
      if ((!purge && saving.current) || current.current !== base) {
        schedule();
        return;
      }
      saving.current = true;
      try {
        await store(u, result);
        publish(result);
        loaded.current = true;
        setReady(true);
        return true;
      } finally {
        saving.current = false;
      }
    } catch (e) {
      setError(message(e));
    } finally {
      if (purge) {
        saving.current = false;
        setBusy(false);
      }
      running.current = false;
      setSyncing(false);
    }
  }
  async function commit(change: (d: Doc) => Doc, done: () => void) {
    if (saving.current || !owner.current) {
      setError("保存中です。少し待ってから再度お試しください。");
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      const d = change(current.current);
      await store(owner.current, d);
      publish(d);
      done();
      schedule();
    } catch (e) {
      setError("端末に保存できません。" + message(e));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  async function logout() {
    if (running.current || saving.current) return false;
    const d = current.current;
    if (
      (error && d.changes.length) ||
      d.pending.length ||
      [...heads(d).values()].some((row) => row.length > 1)
    ) {
      setError("未同期の変更を確認してください。");
      return false;
    }
    clearTimeout(timer.current);
    saving.current = true;
    try {
      if (owner.current && !sandbox) await clear(owner.current);
      releaseSession();
      setReady(false);
      setUser(undefined);
      setError("");
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      saving.current = false;
    }
  }
  useEffect(() => {
    const refresh = () => {
      if (
        document.visibilityState === "visible" &&
        !saving.current &&
        owner.current &&
        !expired()
      )
        schedule();
    };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    const id = setInterval(refresh, 120000);
    return () => {
      clearInterval(id);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return {
    user,
    doc,
    error,
    busy,
    ready,
    syncing,
    login,
    sync,
    commit,
    logout,
  };
}
