import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  BookOpen,
  Check,
  Clock,
  Cloud,
  List,
  PenLine,
  Trash2,
  X,
  CalendarPlus,
} from "lucide-react";
import registry from "../apps.json";
import text from "../questions.txt?raw";
import {
  add,
  heads,
  compareCreated,
  localDate,
  format,
  labels,
  type Answer,
  type Entry,
  type Revision,
  type Doc,
  type Value,
} from "./model";
import { sandbox, clientId, expired } from "./drive";
import { useSession } from "./session";
import { Storage } from "./Storage";
import { Sync, Login } from "./Synchronization";
import { Head, Btn, Seed, colors } from "./ui";
import { History, clean } from "./History";
import { PredictionGroups, type Group } from "./PredictionGroups";
import "./style.css";
const questions = text
  .trim()
  .split(/\r?\n/)
  .map((s) => s.replaceAll("|", ""));
function calendar(at: number) {
  const stamp = (n: number) =>
    new Date(n).toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const content = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//goma//Prediction//JA",
    "BEGIN:VEVENT",
    "UID:goma-" + at + "@goma.local",
    "DTSTAMP:" + stamp(Date.now()),
    "DTSTART:" + stamp(at),
    "DTEND:" + stamp(at + 900000),
    "SUMMARY:goma の答え合わせ",
    "BEGIN:VALARM",
    "TRIGGER:PT0M",
    "ACTION:DISPLAY",
    "DESCRIPTION:答え合わせの時間です",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([content], { type: "text/calendar;charset=utf-8" }),
  );
  a.download = "goma.ics";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function setting(d: Doc, key: string) {
  const g = heads(d).get(key);
  return g && g.length > 1 ? null : g?.[0];
}
function App() {
  const s = useSession();
  const [page, P] = useState("launcher"),
    [now, tick] = useState(Date.now()),
    [filter, F] = useState(clean),
    [chosen, choose] = useState<Entry>(),
    [number, N] = useState(1),
    [answer, A] = useState(""),
    [question, Q] = useState(""),
    [due, D] = useState(""),
    [note, M] = useState(""),
    [verdict, V] = useState(0),
    [alert, warn] = useState(""),
    [back, B] = useState("pending"),
    [init, initDone] = useState(false),
    [notify, setNotify] = useState(false),
    [search, find] = useState(""),
    [limit, more] = useState(20);
  useEffect(() => {
    const i = setInterval(() => tick(Date.now()), 10000);
    return () => clearInterval(i);
  }, []);
  const year = new Date(now).getFullYear();
  const groups = heads(s.doc),
    all = [...groups.values()],
    conflicts = all.filter((g) => g.length > 1);
  const singles = all.filter((g) => g.length === 1).map((g) => g[0]);
  const list = singles.filter((e): e is Entry => e.value.type === "answer");
  const endKey = "deadline-" + year;
  const deadline = (y: number) => {
    const v = groups.get("deadline-" + y)?.[0]?.value;
    return v?.type === "deadline" ? v.at : new Date(y, 11, 31, 20).getTime();
  };
  const customGroups = singles.filter(
    (r): r is Group => r.value.type === "group",
  );
  const byId = new Map(customGroups.map((g) => [g.record, g]));
  const groupCounts = new Map<string, number>();
  for (const rows of all)
    for (const { value: v } of rows)
      if (v.type === "answer" && !v.review && v.groupId)
        groupCounts.set(v.groupId, (groupCounts.get(v.groupId) ?? 0) + 1);
  const [groupId, setGroupId] = useState("");
  const preference = "goma:last-group:" + s.user?.sub;
  function selectGroup(id: string) {
    setGroupId(id);
    try {
      localStorage.setItem(preference, id);
    } catch {
      /* Storage may be unavailable. */
    }
  }
  const selected = byId.get(groupId);
  const when = (x: Answer) =>
    x.kind === "年末"
      ? deadline(x.year!)
      : (byId.get(x.groupId ?? "")?.value.at ?? x.due);
  const pending = list
      .filter((e) => !e.value.review)
      .sort((a, b) => when(a.value) - when(b.value) || compareCreated(a, b)),
    ready = pending.filter(
      (e) =>
        when(e.value) <= now &&
        (!e.value.groupId || (groups.get(e.value.groupId)?.length ?? 0) <= 1) &&
        (e.value.kind !== "年末" ||
          (groups.get("deadline-" + e.value.year)?.length ?? 0) <= 1),
    ),
    past = list.filter((e) => e.value.review);
  const key = (i: number) => "annual-" + year + "-" + i;
  const missing = questions
    .map((_, i) => i + 1)
    .filter(
      (i) =>
        !groups.has(key(i)) || groups.get(key(i))?.[0].value.type === "deleted",
    );
  const skipped = questions
    .map((_, i) => i + 1)
    .filter((i) => groups.get(key(i))?.[0].value.type === "skip");
  const counts = labels.map(
    (l) => past.filter((e) => e.value.review?.result === l).length,
  );
  const unsent = new Set([
    ...s.doc.changes
      .filter((c) => s.doc.pending.includes(c.id))
      .map((c) => c.record),
    ...conflicts.map((row) => row[0].record),
  ]).size;
  const status = s.syncing
    ? "同期中"
    : unsent
      ? "未同期 " + unsent + "件"
      : s.error
        ? "同期エラー"
        : expired()
          ? "再接続"
          : sandbox
            ? "ローカル"
            : "同期済み";
  const app = registry.find((a) => a.id === "predictions")!;
  function go(p: string) {
    if (p === "pending") more(20);
    P(p);
    tick(Date.now());
    warn("");
    window.scrollTo(0, 0);
  }
  function commit(fn: (d: Doc) => Doc, done: () => void) {
    s.commit(fn, done);
  }
  function put(
    record: string,
    value: Value,
    base: Revision | undefined,
    done: () => void,
  ) {
    commit((d) => {
      const latest = setting(d, record);
      if (latest === null || latest?.id !== base?.id)
        throw Error(
          "ほかの端末で変更されました。最新の記録を開き直してください。",
        );
      if (
        value.type === "deleted" &&
        base?.value.type === "group" &&
        [...heads(d).values()].some((rows) =>
          rows.some(
            ({ value: v }) =>
              v.type === "answer" && !v.review && v.groupId === record,
          ),
        )
      )
        throw Error("未判定の予想が残っています。");
      if (
        value.type === "answer" &&
        value.groupId &&
        !value.review &&
        setting(d, value.groupId)?.id !== byId.get(value.groupId)?.id
      )
        throw Error("グループが変更されました。日時を確認してください。");
      return add(d, record, value);
    }, done);
  }
  const [annualBase, remember] = useState<Revision>();
  const [workYear, setWorkYear] = useState(year);
  function annual(i: number) {
    setWorkYear(year);
    if ((groups.get(key(i))?.length ?? 0) > 1) {
      go("sync");
      return;
    }
    remember(groups.get(key(i))?.[0]);
    N(i);
    A("");
    go("year");
  }
  function next(skip: boolean) {
    if (year !== workYear) {
      warn("年が変わりました。予想メニューから再開してください。");
      return;
    }
    if (!skip && !answer.trim()) {
      warn("予想を入力するか、スキップしてください。");
      return;
    }
    const value: Value = skip
      ? { type: "skip", year, number }
      : {
          type: "answer",
          kind: "年末",
          year,
          number,
          question: questions[number - 1],
          text: answer.trim(),
          created: Date.now(),
          due: deadline(year),
        };
    put(key(number), value, annualBase, () => {
      const next =
        missing.find((i) => i > number) || missing.find((i) => i !== number);
      if (next) annual(next);
      else go("complete");
    });
  }
  function edit(item?: Entry) {
    choose(item);
    Q(item?.value.question || "");
    A(item?.value.text || "");
    let last = groupId;
    try {
      last = localStorage.getItem(preference) ?? last;
    } catch {}
    setGroupId(
      item
        ? (item.value.groupId ?? "")
        : byId.has(last)
          ? last
          : customGroups.length === 1
            ? customGroups[0].record
            : "",
    );
    go("edit");
  }
  function review(e?: Entry) {
    choose(e);
    M("");
    go(e ? "judge" : "none");
  }
  function remove(e: Entry, from: string) {
    choose(e);
    B(from);
    go("delete");
  }
  function reset() {
    setGroupId("");
    initDone(false);
    F(clean);
    choose(undefined);
    remember(undefined);
    A("");
    M("");
    Q("");
    find("");
    go("launcher");
  }
  const [settingsBase, setBase] = useState<Revision>();
  useEffect(() => {
    if (!s.ready || !s.user || !s.doc.initialized || !("storage" in navigator))
      return;
    navigator.storage.persist?.().catch(() => {});
  }, [s.ready, s.user?.sub, s.doc.initialized]);

  const noticeKey = "goma:notice:" + s.user?.sub;
  useEffect(() => {
    if (s.user) setNotify(localStorage.getItem(noticeKey) === "yes");
  }, [noticeKey]);
  useEffect(() => {
    if (
      !s.ready ||
      !notify ||
      !ready.length ||
      !("Notification" in window) ||
      Notification.permission !== "granted"
    )
      return;
    const k = noticeKey + ":seen",
      ids = ready
        .map((e) => e.id)
        .sort()
        .join();
    if (localStorage.getItem(k) === ids) return;
    const body = ready.length + "件の予想を振り返ろう。";
    if ("serviceWorker" in navigator && navigator.serviceWorker.controller)
      navigator.serviceWorker.ready
        .then((r) =>
          r.showNotification("答え合わせの時間です！", {
            body,
            tag: "goma",
            icon: "./192.png",
          }),
        )
        .then(() => localStorage.setItem(k, ids))
        .catch(() => {});
    else
      try {
        new Notification("答え合わせの時間です！", { body });
        localStorage.setItem(k, ids);
      } catch {}
  }, [notify, now, s.ready, ready.length]);
  async function notification() {
    if (notify) {
      setNotify(false);
      localStorage.removeItem(noticeKey);
      return;
    }
    if (
      !("Notification" in window) ||
      (await Notification.requestPermission()) !== "granted"
    ) {
      warn(
        "通知を許可できません。端末の設定またはカレンダーをご利用ください。",
      );
      return;
    }
    localStorage.setItem(noticeKey, "yes");
    setNotify(true);
  }
  const syncButton = (
    <button
      className={"badge " + (unsent || s.error || expired() ? "red" : "mint")}
      onClick={() => go("sync")}
    >
      <Cloud size={20} />
      {status}
    </button>
  );
  const error = alert ? <p role="alert">{alert}</p> : null;
  const x = chosen?.value;
  const top = (title: string, tag: string, to = "dash") => (
    <Head title={title} tag={tag} back={() => go(to)} />
  );
  const ICS = (at: number) => (
    <Btn icon={CalendarPlus} on={() => calendar(at)}>
      カレンダーに追加
    </Btn>
  );
  function screen() {
    if (!s.ready) return <Login s={s} />;
    if (!init && !s.doc.initialized && !s.doc.changes.length)
      return (
        <>
          <h1>初めてのご利用ですか？</h1>
          <article>{s.user?.email}</article>
          <article className="yellow">
            <h2>記録が見つかりません</h2>この Drive に goma
            の記録はありません。機種変更の方は、以前のアカウントかどうか確認してください。
          </article>
          <Btn
            color="mint"
            on={() =>
              commit(
                (d) => ({ ...d, initialized: true }),
                () => {
                  initDone(true);
                },
              )
            }
          >
            初めて使う
          </Btn>
          <Btn on={() => s.logout()}>アカウントを選び直す</Btn>
        </>
      );
    if (
      !init &&
      !sandbox &&
      s.doc.changes.length &&
      page === "launcher" &&
      !s.error
    ) {
      return (
        <>
          <header>
            <strong className="logo">goma</strong>
            {syncButton}
          </header>
          <h1>記録を読み込みました</h1>
          <article>{s.user?.email}</article>
          <article className="mint">
            <h2>予想アプリ　{list.length}件</h2>答え合わせ待ち　{ready.length}件
            <br />
            答え合わせ済み　{past.length}件
          </article>
          <Btn color="yellow" on={() => initDone(true)}>
            ホームへ
          </Btn>
          <Btn on={() => go("sync")}>アカウントと同期</Btn>
        </>
      );
    }
    if (page === "storage") return <Storage s={s} back={() => go("sync")} />;
    if (page === "sync")
      return (
        <Sync
          manage={() => go("storage")}
          s={s}
          back={() => {
            initDone(true);
            go("launcher");
          }}
          logout={async () => {
            if (await s.logout()) reset();
          }}
        />
      );
    if (page === "launcher")
      return (
        <div className="launcher">
          <header>
            <strong className="logo">goma</strong>
            {syncButton}
          </header>
          <hr />
          <b>MY APPS　 /　 {String(registry.length).padStart(2, "0")}</b>
          <button
            className="tile"
            style={{ background: app.color }}
            onClick={() => go("dash")}
          >
            <div className="row">
              <div className="sticker">
                <Seed />
              </div>
              <ArrowRight />
            </div>
            <h1>{app.name}</h1>
            {app.description}
          </button>
          {ready.length > 0 && (
            <Btn color="purple" on={() => review(ready[0])}>
              答え合わせ待ち　{ready.length}件
            </Btn>
          )}
          <div className="bottom">
            <Btn icon={Cloud} on={() => go("sync")}>
              {unsent ? "未同期の変更を確認" : "アカウントと同期"}
            </Btn>
            <hr />
            <b>GOMA</b>
          </div>
        </div>
      );
    if (page === "dash")
      return (
        <>
          <header>
            <button
              className="square"
              onClick={() => go("launcher")}
              aria-label="アプリ一覧"
            >
              <ArrowLeft />
            </button>
            <h1>予想アプリ</h1>
            <button
              className="square"
              aria-label="通知設定"
              onClick={() => {
                D(localDate(deadline(year)));
                setBase(groups.get(endKey)?.[0]);
                go("settings");
              }}
            >
              <Bell />
            </button>
          </header>
          <article className="dashboard">
            <div className="row yellow">
              <div>
                予想済み
                <div>
                  <strong>{list.length}</strong>　問
                </div>
              </div>
              <Seed />
            </div>
            <div className="row stats">
              {[ready.length, past.length].map((n, i) => (
                <div key={i}>
                  答え合わせ{i ? "済み" : "待ち"}
                  <div>
                    <strong>{n}</strong>　問
                  </div>
                </div>
              ))}
            </div>
            <div className="bar">
              {counts.map((n, i) => (
                <div key={i} className={colors[i]} style={{ flex: n }} />
              ))}
            </div>
            <div className="row legend">
              {labels.map((v, i) => (
                <div key={i}>
                  <i className={colors[i]} />
                  {v}
                  <div>{counts[i]}</div>
                </div>
              ))}
            </div>
          </article>
          <div className="row">
            <b>MAIN MENU</b>
            {syncButton}
          </div>
          <Btn color="yellow" icon={PenLine} on={() => go("menu")}>
            予想する
          </Btn>
          <Btn color="purple" icon={Check} on={() => review(ready[0])}>
            答え合わせをする<span className="chip">{ready.length} 件</span>
          </Btn>
          {pending.length ? (
            <Btn
              icon={List}
              on={() => {
                find("");
                go("pending");
              }}
            >
              未判定の予想を見る
            </Btn>
          ) : (
            <p>まずは未来の自分に予想を残そう。</p>
          )}
          <Btn
            color="mint"
            icon={Clock}
            on={() => {
              F(clean);
              go("history");
            }}
          >
            過去の答え合わせを見る
          </Btn>
        </>
      );
    if (page === "menu")
      return (
        <>
          {top("どっちで予想する？", "NEW PREDICTION")}
          <button
            className="card yellow"
            onClick={() =>
              missing.length === 100 ? annual(1) : go("progress")
            }
          >
            <div className="row">
              <b>01 / YEAR END</b>
              <ArrowRight />
            </div>
            <h2>年末答え合わせを予想</h2>今年の出来事を100問で予想。
            <br />
            好きなところでスキップできます。
          </button>
          <Btn icon={List} on={() => go("questions")}>
            年末のプリセット{questions.length}問を見る
          </Btn>
          <button className="card mint" onClick={() => edit()}>
            <div className="row">
              <b>02 / CUSTOM</b>
              <ArrowRight />
            </div>
            <h2>カスタマイズ予想</h2>グループを選んで自由に予想。
            <br />
            自分だけの予想を作ろう。
          </button>
          <Btn icon={PenLine} on={() => go("groups")}>
            カスタマイズ予想グループを編集
          </Btn>
          <Btn
            icon={List}
            on={() => {
              find("");
              go("pending");
            }}
          >
            未判定の予想を見る
          </Btn>
        </>
      );
    if (page === "groups")
      return (
        <PredictionGroups
          items={customGroups}
          counts={groupCounts}
          put={put}
          back={() => go("menu")}
        />
      );
    if (page === "questions")
      return (
        <>
          <Head
            title="年末答え合わせの問題一覧"
            tag="YEAR END"
            back={() => go("menu")}
          />
          <article>
            <ol className="questions">
              {questions.map((question, index) => (
                <li key={index}>{question}</li>
              ))}
            </ol>
          </article>
          <Btn on={() => go("menu")}>予想の選択に戻る</Btn>
        </>
      );
    if (page === "year")
      return (
        <>
          <Head
            title="年末答え合わせ"
            tag={"YEAR END / " + year}
            back={() => {
              if (!answer || confirm("入力中の回答を破棄して中断しますか？"))
                go("progress");
            }}
          />
          <div className="row">
            <b>Q. {String(number).padStart(3, "0")} / 100</b>スキップ可
          </div>
          <progress max="100" value={number} />
          <article className="yellow">
            <h2>{questions[number - 1]}</h2>
          </article>
          <label>
            あなたの予想
            <textarea
              key={number}
              value={answer}
              onChange={(e) => A(e.target.value)}
            />
          </label>
          <p>{format(deadline(year))} に答え合わせ</p>
          {error}
          <Btn color="yellow" on={() => next(false)}>
            {missing.filter((i) => i !== number).length
              ? "保存して次へ"
              : "保存して完了"}
          </Btn>
          <div className="row">
            <Btn on={() => next(true)}>スキップ</Btn>
            <Btn
              on={() => {
                if (!answer || confirm("入力中の回答を破棄して中断しますか？"))
                  go("progress");
              }}
            >
              中断する
            </Btn>
          </div>
        </>
      );
    if (page === "progress" || page === "complete")
      return (
        <>
          {top(
            missing.length ? "ここまでの記録" : "100問終了！",
            "YEAR END",
            "menu",
          )}
          <article className="yellow">
            <Seed />
            <h1>{100 - missing.length} / 100</h1>回答済み{" "}
            {100 - missing.length - skipped.length}件　スキップ {skipped.length}
            件<p>{format(deadline(year))} に答え合わせ</p>
          </article>
          {missing.length > 0 && (
            <Btn color="yellow" on={() => annual(missing[0])}>
              第{missing[0]}問から再開
            </Btn>
          )}
          {!!skipped.length && (
            <details>
              <summary>スキップした問題へ</summary>
              {skipped.map((i) => (
                <Btn key={i} on={() => annual(i)}>
                  {i}. {questions[i - 1]}
                </Btn>
              ))}
            </details>
          )}
          {ICS(deadline(year))}
          <Btn on={() => go("dash")}>予想アプリに戻る</Btn>
        </>
      );
    if (page === "pending") {
      const matches = pending.filter((e) =>
        (e.value.question + e.value.text).includes(search),
      );
      return (
        <>
          {top("未判定の予想", "MY PREDICTIONS")}
          <small>
            全{pending.length}件 / 答え合わせ日時順（同日時は作成順）
          </small>
          <input
            type="search"
            placeholder="お題・回答で検索"
            value={search}
            onChange={(e) => {
              find(e.target.value);
              more(20);
            }}
          />
          <small>
            {search && matches.length + "件該当　"}
            {Math.min(matches.length, limit)}件表示
          </small>
          {matches.slice(0, limit).map((e) => (
            <button className="card" key={e.id} onClick={() => edit(e)}>
              <div className="row">
                <small>
                  {byId.get(e.value.groupId ?? "")?.value.name}{" "}
                  {format(when(e.value))}
                </small>
                <PenLine />
              </div>
              <h3>{e.value.question}</h3>
              <div className="excerpt">{e.value.text}</div>
            </button>
          ))}
          {matches.length > limit && (
            <Btn on={() => more(limit + 20)}>さらに表示</Btn>
          )}
          <Btn on={() => go("menu")} color="yellow">
            予想する
          </Btn>
        </>
      );
    }
    if (page === "edit")
      return (
        <>
          {top(
            x ? "予想を編集" : "カスタマイズ予想",
            x?.kind === "年末" ? "YEAR END" : "CUSTOM",
            x ? "pending" : "menu",
          )}
          {!x && !customGroups.length ? (
            <>
              <p>まずグループを作成して、答え合わせ日時を設定してください。</p>
              <Btn color="yellow" on={() => go("groups")}>
                カスタマイズ予想グループを編集
              </Btn>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const again =
                  (e.nativeEvent as SubmitEvent).submitter?.getAttribute(
                    "value",
                  ) === "again";
                const targetDate =
                  selected?.value.at ?? (x ? when(x) : undefined);
                if (
                  targetDate === undefined ||
                  (!selected && x?.groupId && byId.has(x.groupId))
                )
                  return warn("グループを選択してください。");
                if (!question.trim() || !answer.trim())
                  return warn("お題と予想を入力してください。");
                const item: Answer = {
                  type: "answer",
                  kind: "カスタマイズ",
                  created: Date.now(),
                  ...x,
                  question: question.trim(),
                  text: answer.trim(),
                  groupId: selected?.record ?? x?.groupId,
                  due: targetDate,
                };
                const id = chosen?.record || crypto.randomUUID();
                put(id, item, chosen, () => {
                  if (selected) selectGroup(selected.record);
                  if (again) {
                    choose(undefined);
                    Q("");
                    A("");
                    go("edit");
                    return;
                  }
                  D(localDate(item.due));
                  go(x ? "pending" : "saved");
                });
              }}
            >
              {x?.kind === "年末" ? (
                <article className="yellow">{question}</article>
              ) : (
                <>
                  <label>
                    グループ
                    <select
                      required={!x || byId.has(x.groupId ?? "")}
                      value={selected?.record ?? ""}
                      onChange={(e) => selectGroup(e.target.value)}
                    >
                      <option value="" disabled>
                        {x && !byId.has(x.groupId ?? "")
                          ? "未分類（従来の日時を維持）"
                          : "グループを選択"}
                      </option>
                      {customGroups.map((g) => (
                        <option key={g.record} value={g.record}>
                          {g.value.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    お題
                    <input
                      required
                      value={question}
                      onChange={(e) => Q(e.target.value)}
                    />
                  </label>
                </>
              )}
              <label>
                あなたの予想
                <textarea
                  required
                  value={answer}
                  onChange={(e) => A(e.target.value)}
                />
              </label>
              <p>
                答え合わせ日時　
                {selected
                  ? format(selected.value.at)
                  : x
                    ? format(when(x))
                    : "グループを選択してください"}
              </p>
              {error}
              {!x && (
                <button className="btn mint" type="submit" value="again">
                  予想を保存して新しい予想をする
                  <ArrowRight />
                </button>
              )}
              <Btn submit icon={Check} color="yellow">
                {x ? "変更を保存する" : "予想を保存する"}
              </Btn>
            </form>
          )}
          {x && chosen && (
            <>
              {ready.some((r) => r.id === chosen.id) ? (
                <Btn on={() => review(chosen)}>答え合わせへ</Btn>
              ) : (
                ICS(when(x))
              )}
              <Btn icon={Trash2} on={() => remove(chosen, "edit")}>
                この予想を削除
              </Btn>
            </>
          )}
        </>
      );
    if (page === "saved")
      return (
        <>
          {top("予想を保存しました", "SAVED")}
          <article className="mint">
            <Seed />
            <h3>{question}</h3>
            <p>{answer}</p>
            {format(new Date(due).getTime())}
          </article>
          {ICS(new Date(due).getTime())}
          <Btn color="yellow" on={() => go("dash")}>
            予想アプリに戻る
          </Btn>
        </>
      );
    if (page === "none")
      return (
        <>
          {top("答え合わせ待ちなし", "REVIEW")}
          <Seed />
          <p>期限が来た予想はありません。</p>
          <Btn on={() => go("menu")} color="yellow">
            予想する
          </Btn>
        </>
      );
    if (page === "judge" && x)
      return (
        <>
          {top("答え合わせ", "REVIEW")}
          <p>残り {ready.length} 件</p>
          <article className="purple">
            <h3>{x.question}</h3>
            <hr />
            あなたの予想<h2>{x.text}</h2>予想日　{format(x.created)}
          </article>
          <h2>実際はどうだった？</h2>
          {labels.map((l, i) => (
            <Btn
              key={l}
              icon={[Check, ArrowRight, X][i]}
              color={colors[i]}
              on={() => {
                V(i);
                go("result");
              }}
            >
              {l}
            </Btn>
          ))}
        </>
      );
    if (page === "result" && x && chosen)
      return (
        <>
          {top("実際の結果を残そう", "RESULT", "judge")}
          <article className={colors[verdict]}>
            <h2>{labels[verdict]}</h2>
            {x.question}
            <p>予想　{x.text}</p>
          </article>
          <label>
            実際はどうだった？　メモ（任意）
            <textarea value={note} onChange={(e) => M(e.target.value)} />
          </label>
          <small>メモは過去の答え合わせから読めます。</small>
          <Btn
            color="yellow"
            icon={Check}
            on={() =>
              put(
                chosen.record,
                {
                  ...x,
                  due: x.kind === "年末" ? x.due : when(x),
                  review: { at: Date.now(), result: labels[verdict], note },
                },
                chosen,
                () => go("reviewed"),
              )
            }
          >
            判定を保存する
          </Btn>
          <Btn on={() => go("judge")}>判定を選び直す</Btn>
        </>
      );
    if (page === "reviewed")
      return (
        <>
          {top("判定を保存しました", "SAVED")}
          <article className="mint">
            <Seed />
            <p>
              {ready.length
                ? "あと" + ready.length + "件の答え合わせがあります。"
                : "今日の答え合わせは完了です！"}
            </p>
          </article>
          {!!ready.length && (
            <Btn color="yellow" on={() => review(ready[0])}>
              次の答え合わせへ
            </Btn>
          )}
          <Btn
            on={() => {
              F(clean);
              go("history");
            }}
          >
            過去の答え合わせを見る
          </Btn>
        </>
      );
    if (page === "history")
      return (
        <History
          items={past}
          filter={filter}
          setFilter={F}
          back={() => go("dash")}
          remove={(e) => remove(e, "history")}
        />
      );
    if (page === "delete" && x && chosen)
      return (
        <>
          {top("予想を削除しますか？", "DELETE", back)}
          <article className="red">
            {x.question}
            <h2>{x.text}</h2>
          </article>
          判定・結果メモもゴミ箱に移します。30日後から同期時に自動で完全削除します。
          <Btn
            color="red"
            icon={Trash2}
            on={() =>
              put(chosen.record, { type: "deleted" }, chosen, () => {
                choose(undefined);
                Q("");
                A("");
                M("");
                go("deleted");
              })
            }
          >
            削除する
          </Btn>
          <Btn on={() => go(back)}>キャンセル</Btn>
        </>
      );
    if (page === "deleted")
      return (
        <>
          {top("予想を削除しました", "DELETED")}
          <Btn on={() => go("storage")}>ゴミ箱と保存容量</Btn>
          <Seed />
          <Btn
            color="mint"
            on={() => go(back === "history" ? "history" : "pending")}
          >
            一覧に戻る
          </Btn>
        </>
      );
    if (page === "settings")
      return (
        <>
          {top("通知設定", "REMINDERS")}
          <Btn color={notify ? "mint" : "yellow"} icon={Bell} on={notification}>
            この端末の通知　{notify ? "オン" : "オフ"}
          </Btn>
          <p>
            起動時と利用中に期限を確認します。アプリを閉じている間の通知にはカレンダーをご利用ください。
          </p>
          <label>
            {year}年の年末100問の答え合わせ
            <input
              type="datetime-local"
              value={due}
              onChange={(e) => D(e.target.value)}
            />
          </label>
          {error}
          <Btn
            color="yellow"
            disabled={!due}
            on={() =>
              put(
                endKey,
                { type: "deadline", at: new Date(due).getTime() },
                settingsBase,
                () => go("dash"),
              )
            }
          >
            日時を保存する
          </Btn>
          {due && ICS(new Date(due).getTime())}
        </>
      );
    return <Btn on={() => go("launcher")}>ホームへ</Btn>;
  }
  return (
    <main>
      {sandbox && <div className="demo">開発用デモ ・ 端末内のみ</div>}
      {screen()}
      {s.ready &&
        page !== "sync" &&
        (s.error || unsent > 0 || s.syncing || expired()) && (
          <button
            className="sync"
            onClick={() => {
              if (
                !["year", "edit", "result", "groups"].includes(page) ||
                confirm("入力中の内容を破棄して同期画面に移動しますか？")
              )
                go("sync");
            }}
          >
            {s.error || status}　→
          </button>
        )}
    </main>
  );
}
// A meta CSP cannot enforce frame-ancestors on static hosting.
const root = document.getElementById("root")!;
if (window.self === window.top) {
  if (clientId) {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    document.head.append(script);
  }
  if (import.meta.env.PROD && "serviceWorker" in navigator)
    navigator.serviceWorker.register("./sw.js").catch(console.error);
  createRoot(root).render(<App />);
} else {
  root.textContent = "goma はブラウザで直接開いてください。";
}
