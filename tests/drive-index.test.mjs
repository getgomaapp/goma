import { DriveIndex } from "../src/drive-index.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
const a = { id: "a", name: "goma.predictions.a", version: "1" },
  b = { ...a, id: "b" };
test("delta cursor covers writes during listing, all pages and tombstones; falls back on gap", async () => {
  const queue = [
    { startPageToken: "t" },
    { files: [a] },
    { changes: [{ fileId: "b", file: b }], newStartPageToken: "u" },
    { changes: [{ fileId: "a", removed: true }], nextPageToken: "v" },
    {
      changes: [{ fileId: "b", file: { ...b, version: "2" } }],
      newStartPageToken: "w",
    },
    { changes: [{ fileId: "b", removed: true }], nextPageToken: "x" },
    {},
    { startPageToken: "y" },
    { files: [a, b] },
    { changes: [], newStartPageToken: "z" },
    { changes: [], newStartPageToken: "zz" },
    { startPageToken: "final" },
    { files: [a, b], incompleteSearch: true },
  ];
  const paths = [];
  const index = new DriveIndex(async (path) => {
    paths.push(path);
    return queue.shift();
  });
  assert.deepEqual(await index.list(), [a, b]);
  assert.deepEqual(await index.list(), [{ ...b, version: "2" }]);
  assert.ok(paths[4].includes("pageToken=v"));
  assert.deepEqual(await index.list(), [a, b]);
  index.expect("a", false);
  await assert.rejects(index.list(), /確認/);
  assert.equal(queue.length, 0);
});
