import { z } from "zod";

// Avoid even the dynamic-code capability probe under the production CSP.
z.config({ jitless: true });

export const labels = ["合ってる", "おしい", "合っていない"] as const;
function identify() {
  if (typeof window === "undefined") return crypto.randomUUID();
  try {
    const k = "goma-device";
    let id = localStorage.getItem(k);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(k, id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
}
export const device = identify();
const answer = z.object({
  type: z.literal("answer"),
  kind: z.enum(["年末", "カスタマイズ"]),
  question: z.string(),
  text: z.string(),
  created: z.number(),
  due: z.number(),
  groupId: z.string().optional(),
  year: z.number().optional(),
  number: z.number().optional(),
  review: z
    .object({ at: z.number(), result: z.enum(labels), note: z.string() })
    .optional(),
});
const value = z.discriminatedUnion("type", [
  answer,
  z.object({ type: z.literal("group"), name: z.string(), at: z.number() }),
  z.object({ type: z.literal("skip"), year: z.number(), number: z.number() }),
  z.object({ type: z.literal("deadline"), at: z.number() }),
  z.object({ type: z.literal("deleted") }),
  z.object({ type: z.literal("pruned") }),
]);
export const revision = z.object({
  device: z.string(),
  schemaVersion: z.literal(1),
  appId: z.literal("predictions"),
  id: z.string().uuid(),
  record: z.string().regex(/^[a-z0-9-]+$/),
  parents: z.array(z.string().uuid()),
  at: z.number(),
  value,
  restoredFrom: z.string().uuid().optional(),
});
export type Revision = z.infer<typeof revision>;
export type Answer = z.infer<typeof answer>;
export type Value = Revision["value"];
export type Entry = Revision & { value: Answer };
// 「両方残す」では作成日時も同じになる。編集で変わらないレコードIDを
// 端末の言語設定に依存しない順序で比較する。
export function compareCreated(a: Entry, b: Entry) {
  return (
    a.value.created - b.value.created ||
    (a.record < b.record ? -1 : a.record > b.record ? 1 : 0)
  );
}

export type Doc = {
  changes: Revision[];
  pending: string[];
  last: number;
  initialized: boolean;
  bytes?: number;
};
export const empty = (): Doc => ({
  changes: [],
  pending: [],
  last: 0,
  initialized: false,
});
export function heads(doc: Doc) {
  const old = new Set(doc.changes.flatMap((c) => c.parents));
  const groups = new Map<string, Revision[]>();
  for (const c of doc.changes)
    if (!old.has(c.id)) {
      const row = groups.get(c.record) ?? [];
      row.push(c);
      groups.set(c.record, row);
    }
  return groups;
}
export function add(doc: Doc, record: string, value: Value, base?: string[]) {
  const parents = base ?? (heads(doc).get(record) || []).map((x) => x.id);
  const item = revision.parse({
    device,
    appId: "predictions",
    schemaVersion: 1,
    id: crypto.randomUUID(),
    at: Date.now(),
    record,
    parents,
    value,
  });
  return {
    ...doc,
    initialized: true,
    changes: [...doc.changes, item],
    pending: [...doc.pending, item.id],
  };
}
export function integrate(
  doc: Doc,
  remote: Revision[],
  confirmed: Set<string>,
) {
  const map = new Map(doc.changes.map((c) => [c.id, c]));
  for (const r of remote) {
    if (map.get(r.id) === r) continue;
    const item = revision.parse(r);
    if (
      map.has(item.id) &&
      JSON.stringify(map.get(item.id)) !== JSON.stringify(item)
    )
      throw Error("同じ版の内容が一致しません。同期を停止しました。");
    if (!map.has(item.id)) map.set(item.id, item);
  }
  for (const c of map.values())
    if (c.parents.some((p) => map.get(p)?.record !== c.record))
      throw Error("変更履歴が不足しています。再読み込みしてください。");
  const changes = [...map.values()];
  const used = new Set(changes.flatMap((c) => c.parents));
  if (changes.some((c) => c.value.type === "pruned" && !used.has(c.id)))
    throw Error("整理済みの履歴に続く記録がありません。同期を停止しました。");
  return {
    ...doc,
    changes,
    pending: doc.pending.filter((id) => !confirmed.has(id)),
    initialized: doc.initialized || !!changes.length,
  };
}
export function resolve(
  doc: Doc,
  row: Revision[],
  keep: Revision,
  both = false,
) {
  const current = heads(doc).get(keep.record) ?? [];
  if (
    current.length !== row.length ||
    current.some((x) => !row.find((r) => r.id === x.id))
  )
    throw Error("別の変更があります。もう一度比較してください。");
  let next = add(doc, keep.record, keep.value);
  if (both)
    for (const r of row)
      if (r.id !== keep.id && r.value.type === "answer")
        next = add(next, crypto.randomUUID(), r.value);
  return next;
}
export const localDate = (n: number) =>
  new Date(n - new Date(n).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
export const format = (n: number) =>
  localDate(n).replace("T", " ").replaceAll("-", ".");
