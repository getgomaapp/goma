import { useState } from "react";
import { Trash2, Undo2, HardDrive } from "lucide-react";
import { format, heads } from "./model";
import { trash, restore } from "./retention";
import type { useSession } from "./session";
import { expired, sandbox } from "./drive";
import { Btn, Head } from "./ui";

function size(n: number) {
  if (n < 1024) return n + " B";
  return n < 1048576
    ? (n / 1024).toFixed(1) + " KB"
    : (n / 1048576).toFixed(2) + " MB";
}
export function Storage({
  s,
  back,
}: {
  s: ReturnType<typeof useSession>;
  back: () => void;
}) {
  const [target, setTarget] = useState(""),
    [message, say] = useState(""),
    [query, search] = useState("");
  const rows = trash(s.doc),
    selected = rows.find((r) => r.item.id === target);
  const count = [...heads(s.doc).values()].filter(
    (g) => g.length === 1 && g[0].value.type === "answer",
  ).length;
  const blocked =
    s.busy || s.syncing || !!s.doc.pending.length || !!s.error || expired();
  function select(id: string) {
    setTarget(id);
    say("");
    window.scrollTo(0, 0);
  }
  function done(text: string) {
    select("");
    say(text);
  }
  if (selected) {
    const v = selected.item.value;
    return (
      <>
        <Head
          title="完全に削除しますか？"
          tag="ERASE"
          back={() => select("")}
        />
        <article className="red">
          <small>
            {v.kind}　削除日 {format(selected.deletion.at)}
          </small>
          <h2>{v.question}</h2>
          {v.text}
          {v.review && (
            <p>
              {v.review.result}　{v.review.note}
            </p>
          )}
        </article>
        <p>
          この予想と過去の回答・結果メモを消去します。取り消せません。別に保存した予想は残ります。
        </p>
        <p>
          同期に必要なID・日時・版のつながりは残ります。別の端末の保存内容は、その端末の次回同期時に更新されます。
        </p>
        {s.error && <p role="alert">{s.error}</p>}
        <Btn
          color="red"
          icon={Trash2}
          disabled={blocked || selected.conflict}
          on={async () => {
            if (await s.sync(target)) done("完全に削除しました。");
          }}
        >
          {s.busy ? "処理中…" : "完全に削除する"}
        </Btn>
        <Btn disabled={s.busy} on={() => select("")}>
          キャンセル
        </Btn>
      </>
    );
  }
  const filtered = rows.filter(({ item: { value: v } }) =>
    [v.question, v.text, v.review?.note]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <Head title="ゴミ箱と保存容量" tag="STORAGE" back={back} />
      {message && (
        <article className="mint" role="status">
          {message}
        </article>
      )}
      <article className="purple">
        <div className="row">
          <b>{sandbox ? "端末内のデモ" : "Google Drive 使用量"}</b>
          <HardDrive aria-hidden />
        </div>
        <h2>{s.doc.bytes === undefined ? "未計測" : size(s.doc.bytes)}</h2>
        予想 {count}件　／　ゴミ箱 {rows.length}件
        <p>予想アプリの履歴・暗号鍵を含むファイルの合計です。</p>
        <small>最終同期　{s.doc.last ? format(s.doc.last) : "未確認"}</small>
      </article>
      <details>
        <summary>保存期間と自動整理</summary>
        <p>
          現在の予想と鍵は無期限に保存します。旧版は更新から90日後、ゴミ箱の内容は削除から30日後に整理します。どちらも同期してから少なくとも同じ日数を確保します。
        </p>
        <p>
          期限後のオンライン同期時に自動で整理します。競合中の予想は解決まで保護し、整理後もID・日時・版のつながりを残します。
        </p>
      </details>
      <h2>ゴミ箱　{rows.length}件</h2>
      {blocked && <p>完全削除にはオンラインでの同期完了が必要です。</p>}
      {s.error && <p role="alert">{s.error}</p>}
      {rows.length > 0 && (
        <input
          type="search"
          aria-label="ゴミ箱を検索"
          placeholder="お題・回答・メモで検索"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {!filtered.length && (
        <article>
          {rows.length ? "該当する予想がありません。" : "ゴミ箱は空です。"}
        </article>
      )}
      {filtered.map(({ deletion, item, expires, conflict, reused }) => {
        const v = item.value;
        return (
          <article key={deletion.id + item.id}>
            <small>
              {v.kind}　削除日 {format(deletion.at)}
            </small>
            <h3>{v.question}</h3>
            <p>{v.text}</p>
            {v.review && (
              <p>
                {v.review.result}　{v.review.note}
              </p>
            )}
            {conflict ? (
              <p>競合を解決するまで保護しています。</p>
            ) : (
              <>
                <small>{format(expires)} 以降に自動削除</small>
                {reused && (
                  <p>現在の予想を上書きせず、別の予想として復元します。</p>
                )}
                <Btn
                  color="mint"
                  icon={Undo2}
                  disabled={s.busy || s.syncing || !!s.error}
                  on={() =>
                    s.commit(
                      (d) => restore(d, item.id),
                      () => done("予想を復元しました。"),
                    )
                  }
                >
                  復元する
                </Btn>
                <Btn
                  icon={Trash2}
                  disabled={blocked}
                  on={() => select(item.id)}
                >
                  完全削除
                </Btn>
              </>
            )}
          </article>
        );
      })}
    </>
  );
}
