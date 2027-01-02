import { useState } from "react";
import { Trash2 } from "lucide-react";
import { format, localDate, type Revision, type Value } from "./model";
import { Btn, Head } from "./ui";

export type Group = Revision & { value: Extract<Value, { type: "group" }> };

export function PredictionGroups({
  items,
  counts,
  put,
  back,
}: {
  items: Group[];
  counts: Map<string, number>;
  put: (
    record: string,
    value: Value,
    base: Revision | undefined,
    done: () => void,
  ) => void;
  back: () => void;
}) {
  const [base, setBase] = useState<Group>();
  const [name, setName] = useState("");
  const [date, setDate] = useState(() => localDate(Date.now() + 86400000));
  const [message, say] = useState("");
  function edit(item?: Group) {
    setBase(item);
    setName(item?.value.name ?? "");
    setDate(localDate(item?.value.at ?? Date.now() + 86400000));
    say("");
    window.scrollTo(0, 0);
  }
  const count = base ? (counts.get(base.record) ?? 0) : 0;
  return (
    <>
      <Head title="カスタマイズ予想グループ" tag="GROUPS" back={back} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const title = name.trim();
          if (!title) return say("グループ名を入力してください。");
          if (
            items.some(
              (g) => g.record !== base?.record && g.value.name === title,
            )
          )
            return say("同じ名前のグループがあります。");
          put(
            base?.record ?? "group-" + crypto.randomUUID(),
            { type: "group", name: title, at: new Date(date).getTime() },
            base,
            () => edit(),
          );
        }}
      >
        <h2>{base ? "グループを編集" : "新しいグループ"}</h2>
        <label>
          グループ名
          <input
            required
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          答え合わせ日時
          <input
            required
            type="datetime-local"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        {count > 0 && (
          <p>
            日時の変更は未判定の予想{count}
            件に反映されます。削除するには先に別のグループへ移動してください。
          </p>
        )}
        {message && <p role="alert">{message}</p>}
        <Btn submit color="yellow">
          {base ? "変更を保存する" : "グループを作成"}
        </Btn>
        {base && (
          <>
            <Btn on={() => edit()}>編集をやめる</Btn>
            <Btn
              disabled={count > 0}
              icon={Trash2}
              on={() => {
                if (
                  confirm(
                    "「" +
                      base.value.name +
                      "」を削除しますか？答え合わせ済みの記録は残ります。",
                  )
                )
                  put(base.record, { type: "deleted" }, base, () => edit());
              }}
            >
              グループを削除
            </Btn>
          </>
        )}
      </form>
      <h2>グループ一覧（{items.length}）</h2>
      {items.map((g) => (
        <button className="card" key={g.record} onClick={() => edit(g)}>
          <div className="row">
            <strong>{g.value.name}</strong>
            <small>編集</small>
          </div>
          {format(g.value.at)}　未判定 {counts.get(g.record) ?? 0}件
        </button>
      ))}
      <Btn on={back}>予想の選択に戻る</Btn>
    </>
  );
}
