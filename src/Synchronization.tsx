import { useState } from "react";
import {
  AlertTriangle,
  Check,
  Cloud,
  RefreshCw,
  LogOut,
  ArrowLeft,
} from "lucide-react";
import { expired, clientId, sandbox } from "./drive";
import { type Revision, heads, resolve, format } from "./model";
import type { useSession } from "./session";
import { Head, Btn, Seed } from "./ui";
type Session = ReturnType<typeof useSession>;
export function Login({ s }: { s: Session }) {
  const { user, busy, error } = s;
  return (
    <>
      <header>
        <strong className="logo">goma</strong>
        <b>{user ? "DRIVE" : "SIGN IN"}</b>
      </header>
      {user ? (
        <>
          <h1>Google Drive に接続</h1>
          <article>{user.email}</article>
          <article className="mint">
            <h2>goma 専用の保存場所</h2>
            予想と結果は端末で暗号化します。記録と復号用の鍵は、あなたの Google
            Drive のアプリ専用領域に保存します。他の写真や書類は読み取りません。
          </article>
          <p>
            以前の記録は自動で暗号化します。初回は完了まで画面を開いたままにしてください。
          </p>
          <Btn disabled={busy} on={() => s.login(true)} color="yellow">
            {busy ? "鍵と記録を確認中…" : "Google Drive に接続する"}
          </Btn>
          <Btn disabled={busy} on={() => s.logout()} icon={ArrowLeft}>
            アカウントを選び直す
          </Btn>
        </>
      ) : (
        <>
          <article className="hero yellow">
            <Seed />
          </article>
          <h2>Google アカウントが必要です</h2>
          <p>
            アプリの記録は Google Drive に保存。
            <br />
            機種変更後も、同じアカウントで同期済みの記録を読み込めます。
          </p>
          {sandbox ? (
            <Btn on={() => s.login()} disabled={busy}>
              ローカルで動作確認
            </Btn>
          ) : (
            <button
              className="btn google"
              disabled={busy || !clientId}
              onClick={() => s.login()}
            >
              <svg viewBox="0 0 24 24" aria-hidden>
                <path
                  fill="#4285F4"
                  d="M12 10H23Q24 17 19 21L15 18Q18 16 18 14H12Z"
                />
                <path fill="#34A853" d="M19 21Q8 29 1 17L5 14Q8 21 15 18Z" />
                <path fill="#FBBC05" d="M1 17Q-1 12 1 7L5 10Q4 12 5 14Z" />
                <path fill="#EA4335" d="M1 7Q8 -5 20 3L17 7Q9 2 5 10Z" />
              </svg>
              {busy ? "ログイン中…" : "Google でログイン"}
            </button>
          )}
          <p>
            <small>
              以前に利用した方は、前回と同じ Google
              アカウントを選んでください。共有端末では利用後にログアウトしてください。
            </small>
          </p>
          {!clientId && !sandbox && (
            <p role="alert">Google クライアント ID が未設定です。</p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <a href="./privacy.html">プライバシーポリシー</a>
    </>
  );
}
function Version({ r }: { r: Revision }) {
  const v = r.value;
  return (
    <>
      {v.type === "answer" ? (
        <>
          <h3>{v.question}</h3>
          <p>{v.text}</p>
          <small>答え合わせ　{format(v.due)}</small>
          {v.review && (
            <p>
              {v.review.result}　{v.review.note}
            </p>
          )}
        </>
      ) : v.type === "group" ? (
        v.name + "　" + format(v.at)
      ) : v.type === "pruned" ? (
        "整理済み"
      ) : v.type === "deleted" ? (
        "削除済み"
      ) : v.type === "skip" ? (
        "スキップ"
      ) : (
        "答え合わせ日時 " + format(v.at)
      )}
    </>
  );
}
export function Sync({
  s,
  back,
  logout,
  manage,
}: {
  s: Session;
  back: () => void;
  logout: () => void;
  manage: () => void;
}) {
  const [selected, select] = useState(""),
    [confirm, setConfirm] = useState(""),
    [logging, out] = useState(false);
  const rows = [...heads(s.doc).values()].filter((r) => r.length > 1);
  const group = rows.find((g) => g.some((r) => r.id === selected));
  const pending = s.doc.pending.length,
    reconnect = expired(),
    block = !!(
      pending ||
      rows.length ||
      s.busy ||
      s.syncing ||
      (s.error && s.doc.changes.length)
    );
  const account = (
    <article>
      <small>Google アカウント</small>
      <h3>{s.user?.email}</h3>
    </article>
  );
  if (logging && !block)
    return (
      <>
        <Head
          back={() => out(false)}
          tag="SIGN OUT"
          title="ログアウトしますか？"
        />
        {account}
        <article className="mint">
          未同期の変更はありません。
          <p>この端末のキャッシュを消去します。Drive の記録は残ります。</p>
        </article>
        <Btn color="red" on={logout}>
          ログアウトする
        </Btn>
        <Btn on={() => out(false)}>キャンセル</Btn>
      </>
    );
  if (group) {
    const chosen = group.find((r) => r.id === confirm);
    const both = confirm === "both";
    const caption = (r: Revision, i: number) =>
      r.device === device
        ? "この端末"
        : group.filter((x) => x.device !== device).length > 1
          ? "Drive " + (i + 1)
          : "Google Drive";
    if (both || chosen)
      return (
        <>
          <Head
            title={both ? "すべて残す" : "上書きの確認"}
            tag="CONFIRM"
            back={() => setConfirm("")}
          />
          <article className={both ? "mint" : "yellow"}>
            {both ? (
              "各回答を別々の予想として残します。"
            ) : (
              <>
                <h2>{caption(chosen!, group.indexOf(chosen!))}の版</h2>
                <Version r={chosen!} />
                <p>他の版は置き換わります。</p>
              </>
            )}
          </article>
          <Btn
            color={both ? "mint" : "red"}
            disabled={s.busy}
            on={() =>
              s.commit(
                (d) => resolve(d, group, chosen || group[0], both),
                () => {
                  select("");
                  setConfirm("");
                },
              )
            }
          >
            {both ? "別々に保存する" : "上書きを確定する"}
          </Btn>
          <Btn on={() => setConfirm("")}>比較に戻る</Btn>
        </>
      );
    return (
      <>
        <Head title="変更を比較する" tag="CONFLICT" back={() => select("")} />
        <p>同じ項目が別の端末でも変更されました。まだ上書きしていません。</p>
        {group.map((r, i) => (
          <article
            key={r.id}
            className={r.device === device ? "yellow" : "purple"}
          >
            <div className="row">
              <b>{caption(r, i)}</b>
              <small>{format(r.at)}</small>
            </div>
            <Version r={r} />
            <Btn
              icon={Check}
              on={() => {
                setConfirm(r.id);
                scrollTo(0, 0);
              }}
            >
              {caption(r, i)}の版を残す
            </Btn>
          </article>
        ))}
        {group.every((r) => r.value.type === "answer") && (
          <Btn color="mint" on={() => setConfirm("both")}>
            両方残す
          </Btn>
        )}
        <Btn on={() => select("")}>判断を保留する</Btn>
      </>
    );
  }
  return (
    <>
      <Head title="アカウントと同期" tag="ACCOUNT" back={back} />
      {account}
      <article
        className={
          s.error || rows.length
            ? "red"
            : block || reconnect
              ? "yellow"
              : "mint"
        }
      >
        <h2>
          {s.syncing
            ? "同期を確認中…"
            : s.error
              ? "同期できません"
              : rows.length
                ? "競合を確認してください"
                : pending
                  ? "未同期の変更があります"
                  : reconnect
                    ? "再接続が必要です"
                    : sandbox
                      ? "ローカル動作確認中"
                      : "すべて同期済み"}
        </h2>
        <p>
          未送信 {pending}件　競合 {rows.length}件<br />
          最終同期　{s.doc.last ? format(s.doc.last) : "未確認"}
        </p>
        保存先　{sandbox ? "このブラウザのみ" : "Google Drive（アプリ専用）"}
      </article>
      {s.error && <p role="alert">{s.error}</p>}
      {!sandbox && (
        <details>
          <summary>暗号化保存について</summary>
          <p>
            端末と Drive の予想・履歴は AES-256-GCM
            で暗号化します。鍵とその予備は同じ Drive に保存されます。
          </p>
          <p>
            機種変更前に「すべて同期済み」を確認してください。Drive
            のアプリデータを削除すると鍵も失われ、端末に残った記録も復元できなくなります。
          </p>
        </details>
      )}
      {rows.map((row) => (
        <Btn
          key={row[0].id}
          color="purple"
          on={() => {
            select(row[0].id);
            setConfirm("");
            scrollTo(0, 0);
          }}
        >
          競合を比較　{format(row[0].at)}
        </Btn>
      ))}
      {pending > 0 && (
        <details>
          <summary>未送信の変更を確認</summary>
          {s.doc.changes
            .filter((c) => s.doc.pending.includes(c.id))
            .map((c) => (
              <article key={c.id}>
                <Version r={c} />
              </article>
            ))}
        </details>
      )}
      <p>
        {block
          ? "未同期の間はログアウトできません。同期が終わるまで端末のデータを消さないでください。"
          : "機種変更時は、新しい端末で同じアカウントを選び、記録の復元を確認してください。"}
      </p>
      <Btn
        color="yellow"
        icon={RefreshCw}
        disabled={s.syncing || s.busy}
        on={() => (expired() ? s.login(true) : s.sync())}
      >
        {reconnect ? "Google Drive に再接続" : "同期状態を再確認"}
      </Btn>
      <Btn on={manage}>ゴミ箱と保存容量</Btn>
      <Btn disabled={block} icon={LogOut} on={() => out(true)}>
        ログアウト
      </Btn>
      <a href="./privacy.html">プライバシーポリシー</a>
    </>
  );
}
import { device } from "./model";
