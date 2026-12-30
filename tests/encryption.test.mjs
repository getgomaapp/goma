import test from "node:test";
import assert from "node:assert/strict";
import { add, empty, heads } from "../src/model.ts";
import { EncryptedStore } from "../src/vault-sync.ts";
import { Vault, importKey, newKey } from "../src/encryption.ts";

const account = "mock-user";
const entry = {
  type: "answer",
  kind: "カスタマイズ",
  created: 1,
  due: 2,
  question: "旅行の予定",
  text: "日本語 🌱\n".repeat(2500),
};
const local = add(empty(), "record", entry);
const change = local.changes[0];
class Mock {
  files = new Map();
  async list() {
    return [...this.files.values()].map(({ id, name, version }) => ({
      id,
      name,
      version,
      createdTime: new Date(0).toISOString(),
    }));
  }
  async create(name, data) {
    const id = crypto.randomUUID();
    this.files.set(id, { id, name, version: "1", data: structuredClone(data) });
    return id;
  }
  async get(id) {
    return structuredClone(this.files.get(id).data);
  }
  async clock() {
    return Date.now();
  }
  async removeBody(id) {
    assert.match(this.files.get(id).name, /predictions\.v2\./);
    this.files.delete(id);
  }
  async removeLegacy(id) {
    assert.match(this.files.get(id).name, /predictions\.v1\./);
    this.files.delete(id);
  }
  keys() {
    return [...this.files.values()].filter((f) => f.name.includes(".key."));
  }
  records() {
    return [...this.files.values()].filter((f) =>
      f.name.includes("predictions.v2."),
    );
  }
  async device(cache) {
    const device = new EncryptedStore(account, this);
    const doc = await device.unlock(cache);
    return { device, doc };
  }
}
test("AES-GCM binds account, revision and cache, and uses a fresh IV", async () => {
  const key = await newKey(),
    a = new Vault(account),
    b = new Vault("other");
  const imported = await importKey(key.keyId, key);
  assert.equal(imported.extractable, false);
  for (const v of [a, b]) v.keys.set(key.keyId, imported);
  const box = await a.seal("cache", entry);
  assert.notEqual(box.iv, (await a.seal("cache", entry)).iv);
  assert.deepEqual(await a.open("cache", box), entry);
  await assert.rejects(a.open(change.id, box));
  await assert.rejects(b.open("cache", box));
  await assert.rejects(
    a.open("cache", { ...box, ciphertext: box.ciphertext.slice(4) }),
  );
});
test("offline save survives restart and a lost upload response without duplicate records", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const cache = await device.cache(local);
  const { device: restarted, doc } = await drive.device(cache);
  assert.deepEqual(doc, local);
  const create = drive.create.bind(drive);
  drive.create = async (...args) => {
    await create(...args);
    throw Error("interrupted");
  };
  await assert.rejects(restarted.sync(doc), /interrupted/);
  drive.create = create;
  const restored = await restarted.sync(doc);
  assert.equal(restored.pending.length, 0);
  assert.equal(drive.records().length, 1);
  assert.deepEqual(restored.changes, local.changes);
  const { device: fresh } = await drive.device();
  assert.deepEqual((await fresh.sync(empty())).changes, local.changes);
});
test("concurrent initialization retains each key and both devices' offline work", async () => {
  const drive = new Mock();
  const [a, b] = await Promise.all([drive.device(), drive.device()]);
  assert.equal(new Set(drive.keys().map((f) => f.name)).size, 2);
  const other = add(empty(), "second", { ...entry, text: "別の端末" });
  await Promise.all([a.device.sync(local), b.device.sync(other)]);
  const { device } = await drive.device();
  assert.equal(heads(await device.sync(empty())).size, 2);
});
test("repair a damaged key copy but never regenerate missing keys over existing data", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const synced = await device.sync(local),
    cache = await device.cache(synced);
  drive.keys()[0].data.material = "broken";
  const recovered = await drive.device(cache);
  assert.deepEqual(recovered.doc, synced);
  assert.equal(
    drive.keys().filter((f) => f.data.material !== "broken").length,
    2,
  );
  for (const f of drive.keys()) drive.files.delete(f.id);
  await assert.rejects(drive.device(), /暗号鍵/);
  await assert.rejects(device.sync(synced), /暗号鍵/);
  drive.files.clear();
  await assert.rejects(drive.device(cache), /暗号鍵/);
  assert.equal(drive.files.size, 0);
});
test("missing or damaged revisions and damaged caches stop synchronization", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const synced = await device.sync(local),
    cache = await device.cache(synced);
  await assert.rejects(drive.device({ ...cache, ciphertext: "broken" }));
  const file = drive.records()[0];
  file.version = "2";
  file.data.ciphertext = "broken";
  await assert.rejects(device.sync(synced), /復号/);
  drive.files.delete(file.id);
  await assert.rejects(device.sync(synced), /見つかりません/);
  assert.equal(drive.records().length, 0);
});
test("legacy originals survive failed verification and are removed only after a verified retry", async () => {
  const drive = new Mock();
  const legacy = await drive.create(
    "goma.predictions.v1." + change.id + ".json",
    change,
  );
  const old = add({ ...local, pending: [] }, "record", { type: "deleted" });
  const { device, doc } = await drive.device(old);
  const get = drive.get.bind(drive);
  drive.get = async (id) => {
    const data = await get(id);
    if (data.ciphertext) data.iv = "broken";
    return data;
  };
  await assert.rejects(device.sync(doc), /復号/);
  assert.ok(drive.files.has(legacy));
  drive.get = get;
  const result = await device.sync(doc);
  assert.ok(!drive.files.has(legacy));
  assert.equal(drive.records().length, 2);
  assert.equal(result.pending.length, 0);
  const restored = await (await drive.device()).device.sync(empty());
  assert.equal(heads(restored).get("record")[0].value.type, "deleted");
  assert.equal(
    restored.changes.find((r) => r.id === change.id).value.question,
    entry.question,
  );
});

import { day, restore, trash, plan } from "../src/retention.ts";
const deleted = { type: "deleted" };
test("the 30/90 day windows start at deletion/replacement and respect later Drive timestamps", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const edited = add(local, "record", { ...entry, text: "latest" });
  const s = await device.sync(edited);
  const at = s.changes[1].at;
  assert.equal(plan(s, at + 90 * day - 1).length, 0);
  assert.equal(
    plan(s, at + 90 * day, undefined, new Map([[s.changes[1].id, at + 1]]))
      .length,
    0,
  );
  drive.clock = async () => at + 90 * day;
  const clean = await device.sync(s);
  assert.equal(clean.changes[0].value.type, "pruned");
  assert.equal(heads(clean).get("record")[0].value.text, "latest");
  drive.clock = async () => 0;
  const d = await device.sync(add(clean, "record", deleted));
  const expires = trash(d)[0].expires;
  assert.equal(plan(d, expires - 1).length, 0);
  assert.equal(
    plan(d, expires, undefined, new Map([[d.changes[2].id, expires]])).length,
    0,
  );
  drive.clock = async () => expires;
  const done = await device.sync(d);
  assert.equal(trash(done).length, 0);
  assert.equal(drive.records().length, 1);
  assert.equal(drive.keys().length, 2);
  assert.equal(
    (await (await drive.device()).device.sync(empty())).changes.filter(
      (r) => r.value.type === "answer",
    ).length,
    0,
  );
});
test("restoring reviewed annual data preserves notes, supports occupied slots and stale selection checks", async () => {
  const v = {
    ...entry,
    kind: "年末",
    year: 2026,
    number: 1,
    review: { note: "メモ", at: 5, result: "おしい" },
  };
  const d = add(add(empty(), "annual-2026-1", v), "annual-2026-1", deleted);
  const id = trash(d)[0].item.id;
  const next = restore(d, id);
  assert.deepEqual(heads(next).get("annual-2026-1")[0].value, v);
  assert.equal(trash(next).length, 0);
  assert.throws(() => restore(next, id));
  const reused = restore(add(d, "annual-2026-1", { ...v, text: "new" }), id);
  assert.equal(heads(reused).size, 2);
  assert.equal(heads(reused).get("annual-2026-1")[0].value.text, "new");
});
test("verified purge erases previous edits, retains unrelated data, and stale clients cannot re-upload purged data", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const prior = await device.sync(
    add(local, "record", { ...entry, text: "second" }),
  );
  const d = await device.sync(
    add(add(prior, "other", { ...entry, text: "safe" }), "record", deleted),
  );
  const id = trash(d)[0].item.id;
  const clean = await device.sync(d, id);
  assert.equal(
    clean.changes.filter((c) => c.value.type === "pruned").length,
    2,
  );
  assert.equal(trash(clean).length, 0);
  assert.equal(heads(clean).get("other")[0].value.text, "safe");
  const stale = (await drive.device()).device;
  const seen = await stale.sync(prior);
  assert.equal(heads(seen).get("record")[0].value.type, "deleted");
  assert.equal(drive.records().length, 2);
  const offline = add(prior, "record", { ...entry, text: "pending" });
  const updated = await stale.sync(offline);
  assert.equal(heads(updated).get("record").length, 2);
  assert.equal(updated.pending.length, 0);
  assert.equal(drive.records().length, 3);
});
test("a concurrent offline edit blocks a stale purge and expiry", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const d = await device.sync(add(local, "record", deleted));
  const other = (await drive.device()).device;
  drive.clock = async () => Date.now() + 150 * day;
  const conflict = await other.sync(
    add(local, "record", { ...entry, text: "offline" }),
  );
  assert.equal(trash(conflict)[0].conflict, true);
  await assert.rejects(device.sync(d, change.id), /ほかの端末/);
  assert.equal(drive.records().length, 3);
});
test("cut readback failure never removes a body; interrupted removal is retried safely", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const d = await device.sync(add(local, "record", deleted));
  const get = drive.get.bind(drive);
  drive.get = async (id) => {
    const data = await get(id);
    if (drive.files.get(id).name.includes(".cut.")) data.iv = "invalid";
    return data;
  };
  await assert.rejects(device.sync(d, change.id), /復号/);
  assert.equal(drive.records().length, 2);
  drive.get = get;
  const remove = drive.removeBody.bind(drive);
  drive.removeBody = async () => {
    throw Error("offline");
  };
  await assert.rejects(device.sync(d), /offline/);
  assert.equal(drive.records().length, 2);
  drive.removeBody = remove;
  const clean = await device.sync(d);
  assert.equal(trash(clean).length, 0);
  assert.equal(drive.records().length, 1);
  const marker = [...drive.files.values()].find((f) =>
    f.name.includes(".cut."),
  );
  drive.files.delete(marker.id);
  await assert.rejects(device.sync(clean), /見つかりません/);
  await assert.rejects((await drive.device()).device.sync(empty()), /不足/);
});
test("restoration survives a pre-trash cache and a second deletion erases the original too", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const d = await device.sync(add(local, "record", deleted));
  const live = await device.sync(restore(d, change.id));
  const old = structuredClone(live);
  delete old.changes.at(-1).restoredFrom;
  const current = await device.sync(old);
  assert.equal(trash(current).length, 0);
  const discarded = await device.sync(add(current, "record", deleted));
  const purged = await device.sync(discarded, trash(discarded)[0].item.id);
  assert.equal(
    purged.changes.filter((r) => r.value.type === "answer").length,
    0,
  );
  assert.equal(drive.records().length, 2);
  assert.equal(trash(await device.sync(old)).length, 0);
});

function dataset(count = 115) {
  const changes = Array.from({ length: count }, (_, i) => ({
    ...change,
    id: crypto.randomUUID(),
    record: "r-" + i,
    value: { ...change.value, text: "test-" + i },
  }));
  return {
    ...empty(),
    initialized: true,
    changes,
    pending: changes.map((c) => c.id),
  };
}
class SnapshotDrive extends Mock {
  snapshots() {
    return [...this.files.values()].filter((f) =>
      f.name.includes(".snapshot."),
    );
  }
  async removeSnapshot(id) {
    assert.match(this.files.get(id).name, /\.snapshot\.v4\./);
    this.files.delete(id);
  }
}
test("snapshot restores unchanged files, fetches late writes and falls back on damaged ciphertext", async () => {
  const drive = new SnapshotDrive(),
    { device } = await drive.device();
  const original = dataset();
  const doc = await device.sync(original);
  assert.equal(drive.snapshots().length, 1);
  assert.equal(drive.records().length, 115);
  const updated = await device.sync(
    add(doc, "r-5", { ...entry, text: "latest" }),
  );
  const get = drive.get.bind(drive);
  let downloads = 0;
  drive.get = async (id) => {
    if (drive.files.get(id)?.name.includes(".predictions.v2.")) downloads++;
    return get(id);
  };
  const restored = await (await drive.device()).device.sync(empty());
  assert.equal(downloads, 1);
  assert.deepEqual(new Set(restored.changes), new Set(updated.changes));
  drive.snapshots()[0].data.ciphertext = "bad";
  downloads = 0;
  const recovered = await (await drive.device()).device.sync(empty());
  assert.equal(downloads, 116);
  assert.deepEqual(new Set(recovered.changes), new Set(updated.changes));
  assert.equal(drive.snapshots().length, 1);
  assert.notEqual(drive.snapshots()[0].data.ciphertext, "bad");
  const originalFile = drive.records()[0];
  originalFile.version = "2";
  originalFile.data.iv = "bad";
  await assert.rejects((await drive.device()).device.sync(empty()), /復号/);
  assert.equal(drive.records().length, 116);
  drive.files.delete(originalFile.id);
  await assert.rejects((await drive.device()).device.sync(empty()), /元の記録/);
});
test("purge also removes cached snapshot, old browser with offline edit still sees a conflict", async () => {
  const drive = new SnapshotDrive(),
    { device } = await drive.device();
  const original = await device.sync(dataset());
  const file = drive.snapshots()[0];
  const deleted = await device.sync(add(original, "r-3", { type: "deleted" }));
  const remove = drive.removeSnapshot.bind(drive);
  drive.removeSnapshot = async () => {
    throw Error("interrupted");
  };
  await assert.rejects(
    device.sync(deleted, trash(deleted)[0].item.id),
    /interrupted/,
  );
  assert.equal(drive.records().length, 116);
  drive.removeSnapshot = remove;
  const done = await device.sync(deleted);
  assert.equal(drive.files.has(file.id), false);
  assert.equal(trash(done).length, 0);
  const other = (await drive.device()).device;
  const conflict = await other.sync(
    add(original, "r-3", { ...entry, text: "offline" }),
  );
  assert.equal(heads(conflict).get("r-3").length, 2);
  assert.equal(conflict.pending.length, 0);
  assert.equal(
    conflict.changes.some((c) => c.value.text === "test-3"),
    false,
  );
});
test("segmented cache preserves unsent edits on failed transaction and detects missing or swapped parts", async () => {
  const drive = new Mock(),
    { device } = await drive.device();
  const doc = dataset(240),
    parts = new Map();
  let header, writeCount;
  const io = {
    read: async (ids) => ids.map((id) => parts.get(id)),
    write: async (manifest, changes, old) => {
      header = { manifest };
      writeCount = changes.size;
      for (const [id, value] of changes) parts.set(id, value);
      for (const id of old) parts.delete(id);
    },
  };
  const original = await device.cache(doc);
  assert.deepEqual((await drive.device(original)).doc, doc);
  await device.local.write(doc, io);
  assert.equal(writeCount, 3);
  const edit = add(doc, "r-6", { ...entry, text: "pending" });
  await assert.rejects(
    device.local.write(edit, {
      ...io,
      write: async () => {
        throw Error("quota");
      },
    }),
    /quota/,
  );
  const reload = async () =>
    new EncryptedStore(account, drive).unlock(header, io);
  assert.deepEqual(await reload(), doc);
  await device.local.write(edit, io);
  assert.equal(writeCount, 1);
  assert.equal(parts.size, 3);
  assert.deepEqual(await reload(), edit);
  const [a, b] = parts.keys();
  const saved = parts.get(a);
  parts.set(a, parts.get(b));
  await assert.rejects(reload(), /復号/);
  parts.delete(a);
  await assert.rejects(reload(), /暗号化/);
  parts.set(a, saved);
  assert.deepEqual(await reload(), edit);
});
