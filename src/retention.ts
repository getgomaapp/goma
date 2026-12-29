import { add, heads, type Revision, type Doc, type Entry } from "./model.ts";

export const day = 86400000;
const stale =
  "ほかの端末の変更を確認してください。同期後にもう一度お試しください。";
export function trash(doc: Doc) {
  const map = new Map(doc.changes.map((r) => [r.id, r]));
  const restored = new Set(doc.changes.map((r) => r.restoredFrom));
  const groups = heads(doc);
  const rows = doc.changes
    .flatMap((deletion) => {
      if (deletion.value.type !== "deleted") return [];
      const group = groups.get(deletion.record)!;
      return deletion.parents.flatMap((id) => {
        const item = map.get(id);
        if (item?.value.type !== "answer" || restored.has(id)) return [];
        return [
          {
            deletion,
            item: item as Entry,
            expires: deletion.at + 30 * day,
            conflict: group.length !== 1,
            reused: group[0]?.id !== deletion.id,
          },
        ];
      });
    })
    .sort((a, b) => b.deletion.at - a.deletion.at);
  // Two devices can independently delete the same revision.
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.item.id)) return false;
    seen.add(r.item.id);
    return true;
  });
}
export function restore(doc: Doc, id: string) {
  const row = trash(doc).find((r) => r.item.id === id);
  if (!row || row.conflict) throw Error(stale);
  // An annual slot may already have another answer. Never replace it.
  const next = add(
    doc,
    row.reused ? crypto.randomUUID() : row.item.record,
    row.item.value,
  );
  next.changes[next.changes.length - 1].restoredFrom = id;
  return next;
}
export function stub(r: Revision): Revision {
  if (r.value.type === "deleted") throw Error(stale);
  return { ...r, device: "", value: { type: "pruned" } };
}

// A deletion covers the answer chain back to (but not through) an earlier deletion.
// An edited answer starts aging when superseded, not on its creation date.
export function plan(
  doc: Doc,
  now: number,
  purge?: string,
  times = new Map<string, number>(),
) {
  const groups = heads(doc);
  const map = new Map(doc.changes.map((r) => [r.id, r]));
  const keep = new Set<string>(),
    drop = new Set<string>(),
    last = new Map<string, number>();
  for (const r of doc.changes) {
    for (const id of r.parents)
      last.set(id, Math.max(last.get(id) ?? 0, r.at, times.get(r.id) ?? 0));
  }
  if (doc.pending.length) throw Error(stale);
  const rows = trash(doc);
  if (purge && !rows.some((r) => r.item.id === purge && !r.conflict))
    throw Error(stale);
  for (const row of rows) {
    const target =
      row.item.id === purge ||
      now >= Math.max(row.expires, (last.get(row.item.id) ?? 0) + 30 * day)
        ? drop
        : keep;
    const stack = [row.item.id];
    while (stack.length) {
      const id = stack.pop()!;
      const c = map.get(id);
      if (!c || c.value.type === "deleted" || target.has(id)) continue;
      target.add(id);
      if (target === drop) {
        stack.push(...c.parents);
        if (c.restoredFrom) stack.push(c.restoredFrom);
      }
    }
  }
  const result = doc.changes.filter(
    (r) =>
      r.value.type !== "deleted" &&
      r.value.type !== "pruned" &&
      groups.get(r.record)?.length === 1 &&
      last.has(r.id) &&
      !keep.has(r.id) &&
      (drop.has(r.id) || now >= last.get(r.id)! + 90 * day),
  );
  if (purge && !result.some((c) => c.id === purge)) throw Error(stale);
  return result.map(stub);
}
export function applyStubs(
  records: Revision[],
  markers: Map<string, Revision>,
) {
  return records.map((r) => {
    const m = markers.get(r.id);
    if (!m) return r;
    // Clients predating trash discarded the optional restore link in their cache.
    const local = stub(r);
    if (!local.restoredFrom && m.restoredFrom)
      local.restoredFrom = m.restoredFrom;
    if (JSON.stringify(local) !== JSON.stringify(m)) throw Error(stale);
    return m;
  });
}
