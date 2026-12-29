import test from "node:test";
import assert from "node:assert/strict";
import {
  compareCreated,
  heads,
  integrate,
  empty,
  add,
  resolve,
} from "../src/model.ts";
const a = {
  type: "answer",
  kind: "年末",
  year: 2026,
  number: 1,
  question: "a",
  text: "24",
  created: 10,
  due: 20,
};
const base = add(empty(), "annual-2026-1", a);
const local = add(base, "annual-2026-1", { ...a, text: "a".repeat(2000) });
const drive = add(base, "annual-2026-1", { ...a, text: "30" });
const merged = integrate(
  local,
  drive.changes,
  new Set(drive.changes.map((r) => r.id)),
);
const row = [...heads(merged).values()][0];
test("two simultaneous edits do not overwrite one another", () => {
  assert.equal(row.length, 2);
  assert.equal(merged.pending.length, 1);
  assert.equal(heads(resolve(merged, row, row[0], true)).size, 2);
  const last = resolve(merged, row, row[1]);
  assert.equal([...heads(last).values()][0][0].value.text, "30");
  assert.throws(() => resolve(last, row, row[0]));
});
test("deletion vs edit is a conflict", () => {
  const deleted = add(base, "annual-2026-1", { type: "deleted" });
  const mixed = integrate(local, deleted.changes, new Set());
  assert.equal([...heads(mixed).values()][0].length, 2);
});
test("reject incomplete and unsupported data", () => {
  assert.throws(() => integrate(empty(), drive.changes.slice(1), new Set()));
  assert.throws(() =>
    integrate(empty(), [{ ...base.changes[0], schemaVersion: 2 }], new Set()),
  );
});

test("equal deadlines use creation time then stable record ID across edits", () => {
  const first = { ...row[0], record: "z", value: { ...a, created: 1 } };
  const second = { ...row[0], record: "a" };
  const third = { ...row[1], record: "b" };
  for (const entries of [
    [third, first, second],
    [second, third, first],
  ]) {
    assert.deepEqual(
      entries.sort(compareCreated).map((e) => e.record),
      ["z", "a", "b"],
    );
  }
  assert.equal(compareCreated(row[0], row[1]), 0);
});
