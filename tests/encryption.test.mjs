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
