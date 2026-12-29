import { useState } from "react";
import { compareCreated, format, localDate, labels, type Entry } from "./model";
import { Btn, Head, Chip, Day } from "./ui";
import { SlidersHorizontal, Trash2, ChevronRight } from "lucide-react";
export const clean = {
  kind: "すべて",
  result: "すべて",
  q: "",
  from: "",
  to: "",
  end: "",
  until: "",
  sort: "答え合わせ日順",
  date: false,
  review: false,
};
type Filters = typeof clean;
export function History({
  items,
  back,
  remove,
  filter,
  setFilter,
}: {
  items: Entry[];
  back: () => void;
  remove: (e: Entry) => void;
  filter: Filters;
  setFilter: (f: Filters) => void;
}) {
  const [draft, set] = useState(filter),
    [show, toggle] = useState(false),
    [detail, choose] = useState(""),
    [limit, more] = useState(20);
  const f = show ? draft : filter;
  const rows = items
    .filter(({ value: x }) => {
      const d = localDate(x.created).slice(0, 10),
        r = localDate(x.review!.at).slice(0, 10);
      return (
        (!f.date || ((!f.from || d >= f.from) && (!f.to || d <= f.to))) &&
        (!f.review || ((!f.end || r >= f.end) && (!f.until || r <= f.until))) &&
        (f.kind === "すべて" || x.kind === f.kind) &&
        (f.result === "すべて" || x.review!.result === f.result) &&
        [x.question, x.text, x.review!.note].some((s) =>
          s.toLowerCase().includes(f.q.trim().toLowerCase()),
        )
      );
    })
    .sort((a, b) =>
      f.sort === "予想日順"
        ? compareCreated(b, a)
        : b.value.review!.at - a.value.review!.at || compareCreated(b, a),
    );
  const item = items.find((r) => r.id === detail);
  if (item) {
    const x = item.value;
    return (
      <>
        <Head title="答え合わせの詳細" tag="HISTORY" back={() => choose("")} />
        <article className="yellow">
          <Chip v={x.review!.result} />
          {x.kind}
          <h2>{x.question}</h2>
        </article>
        <h3>予想　{format(x.created)}</h3>
        <article>{x.text}</article>
        <h3>実際の結果　{format(x.review!.at)}</h3>
        <article>{x.review!.note || "メモなし"}</article>
        <Btn color="mint" on={() => choose("")}>
          履歴に戻る
        </Btn>
        <Btn icon={Trash2} on={() => remove(item)}>
          この予想を削除
        </Btn>
      </>
    );
  }
  function options(
    key: "kind" | "result" | "sort",
    title: string,
    values: string[],
  ) {
    return (
      <section>
        <h3>{title}</h3>
        <div className="row choices">
          {values.map((v) => (
            <button
              key={v}
              aria-pressed={draft[key] === v}
              onClick={() => set({ ...draft, [key]: v })}
            >
              {v}
            </button>
          ))}
        </div>
      </section>
    );
  }
  function period(
    key: "date" | "review",
    text: string,
    a: "from" | "end",
    b: "to" | "until",
  ) {
    return (
      <section>
        <div className="row">
          <h3>{text}</h3>
          {!f[key] && <small>指定なし</small>}
          <button
            onClick={() => set({ ...draft, [key]: !f[key], [a]: "", [b]: "" })}
          >
            {f[key] ? "× 解除" : "期間を指定"}
          </button>
        </div>
        {f[key] && (
          <div className="row dates">
            {[a, b].map((v, i) => (
              <label key={v}>
                {i ? "終了日" : "開始日"}
                <input
                  type="date"
                  value={f[v]}
                  onChange={(e) => set({ ...draft, [v]: e.target.value })}
                />
              </label>
            ))}
          </div>
        )}
      </section>
    );
  }
  const reset = () => {
    set(clean);
    setFilter(clean);
    more(20);
    toggle(false);
  };
  const invalid =
    (f.date && f.to && f.from > f.to) ||
    (f.review && f.until && f.end > f.until);
  if (show)
    return (
      <>
        <Head back={() => toggle(false)} tag="FILTER" title="履歴を絞り込む" />
        {options("kind", "予想の種類", ["すべて", "年末", "カスタマイズ"])}
        {options("result", "判定", ["すべて", ...labels])}
        <small>開始日・終了日はどちらも省略できます。</small>
        {period("date", "予想日", "from", "to")}
        {period("review", "答え合わせ日", "end", "until")}
        {options("sort", "並び順", ["答え合わせ日順", "予想日順"])}
        {invalid && <p role="alert">終了日は開始日以降にしてください。</p>}
        <Btn
          color="yellow"
          disabled={!!invalid}
          on={() => {
            setFilter(draft);
            toggle(false);
            more(20);
            scrollTo(0, 0);
          }}
        >
          {rows.length}件の結果を見る
        </Btn>
        <Btn on={reset}>条件をリセット</Btn>
      </>
    );
  return (
    <>
      <Head back={back} title="過去の答え合わせ" tag="HISTORY" />
      <input
        aria-label="検索"
        type="search"
        placeholder="お題・予想・結果メモで検索"
        value={f.q}
        onChange={(e) => {
          setFilter({ ...f, q: e.target.value });
          more(20);
        }}
      />
      <Btn
        color="yellow"
        icon={SlidersHorizontal}
        on={() => {
          set(filter);
          toggle(true);
        }}
      >
        絞り込み
      </Btn>
      <div className="row">
        <small>
          {rows.length}件 / {f.sort}
        </small>
        {JSON.stringify(f) !== JSON.stringify(clean) && (
          <button onClick={reset}>条件を解除</button>
        )}
      </div>
      {!rows.length && (
        <article>
          {items.length
            ? "条件に合う履歴はありません。"
            : "まだ答え合わせがありません。"}
        </article>
      )}
      {rows.slice(0, limit).map((r) => (
        <button
          className="card"
          key={r.id}
          onClick={() => {
            choose(r.id);
            scrollTo(0, 0);
          }}
        >
          <Chip v={r.value.review!.result} />
          <small>
            <Day n={r.value.review!.at} /> / {r.value.kind}
          </small>
          <h3>{r.value.question}</h3>
          <div className="excerpt">予想　{r.value.text}</div>
          <div className="excerpt">
            結果　{r.value.review!.note || "メモなし"}
          </div>
        </button>
      ))}
      {limit < rows.length && (
        <Btn icon={ChevronRight} on={() => more(limit + 20)}>
          さらに表示
        </Btn>
      )}
    </>
  );
}
