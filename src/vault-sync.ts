import { LocalCache, type CacheIO } from "./local-cache.ts";
import { Snapshots, batches, tag as fileTag } from "./snapshots.ts";
import { plan, applyStubs } from "./retention.ts";
import { z } from "zod";
import { Vault, app, importKey, keyError, newKey } from "./encryption.ts";
import {
  empty,
  integrate,
  revision,
  type Doc,
  type Revision,
} from "./model.ts";

export type FileInfo = {
  name: string;
  id: string;
  version: string;
  size?: string;
  createdTime?: string;
};
export interface Remote {
  list(force?: boolean): Promise<FileInfo[]>;
  removeSnapshot(id: string): Promise<void>;
  get(id: string): Promise<unknown>;
  create(name: string, data: unknown): Promise<string>;
  clock(): Promise<number>;
  removeBody(id: string): Promise<void>;
  removeLegacy(id: string): Promise<void>;
}
const uuid = z.string().uuid();
const prefix = "goma." + app + ".";
const localSchema = z.object({
  changes: z.array(revision),
  pending: z.array(z.string().uuid()),
  last: z.number(),
  initialized: z.boolean(),
  bytes: z.number().optional(),
});
const missing = "以前の Drive の記録が見つかりません。上書きを停止しました。";
const incomplete =
  "Drive への保存を確認できません。端末の記録を残して再試行してください。";

function validateDoc(data: unknown) {
  const doc = localSchema.parse(data);
  const ids = new Set(doc.changes.map((c) => c.id));
  if (ids.size !== doc.changes.length || doc.pending.some((id) => !ids.has(id)))
    throw Error(incomplete);
  return doc;
}

export class EncryptedStore {
  private vault: Vault;
  readonly local: LocalCache;
  private snapshots: Snapshots;
  // Only trust a previously verified file while its Drive ID and version match.
  private packs = new Map<string, Revision[]>();
  private verified = new Map<string, Revision>();
  readonly account: string;
  private remote: Remote;
  constructor(account: string, remote: Remote) {
    this.account = account;
    this.remote = remote;
    this.vault = new Vault(account);
    this.local = new LocalCache(this.vault);
    this.snapshots = new Snapshots(remote, this.vault);
  }

  private async inventory(force = false) {
    const files = await this.remote.list(force);
    const keys = new Map<string, string[]>(),
      snapshotFiles = [],
      cuts = [],
      records = [];
    for (const file of files) {
      if (!file.name.startsWith(prefix)) throw Error(incomplete);
      const name = file.name.slice(prefix.length);
      const k = /^key\.v2\.([a-f0-9]{64})\.json$/.exec(name);
      if (k) {
        const ids = keys.get(k[1]) ?? [];
        if (!ids.includes(file.id)) ids.push(file.id);
        keys.set(k[1], ids);
        continue;
      }
      const snapshot = /^snapshot\.v4\.([a-f0-9-]{36})\.json$/.exec(name);
      if (snapshot && uuid.safeParse(snapshot[1]).success) {
        snapshotFiles.push({ ...file, slot: "snapshot/" + snapshot[1] });
        continue;
      }
      const cut = /^cut\.v3\.([a-f0-9-]{36})\.json$/.exec(name);
      if (cut && uuid.safeParse(cut[1]).success) {
        cuts.push({ ...file, slot: "cut/" + cut[1] });
        continue;
      }
      const r = /^(v1|v2)\.([a-f0-9-]{36})\.json$/.exec(name);
      if (!r || !uuid.safeParse(r[2]).success)
        throw Error("未対応の保存形式です。アプリを更新してください。");
      records.push({ ...file, legacy: r[1] === "v1", change: r[2] });
    }
    return {
      keys,
      records,
      snapshotFiles,
      cuts,
      bytes: files.every(
        (f) => f.size != null && Number.isSafeInteger(Number(f.size)),
      )
        ? files.reduce((n, f) => n + Number(f.size), 0)
        : undefined,
    };
  }

  // Multiple devices may bootstrap concurrently. Never replace an existing key.
  private async loadKeys(keys: Map<string, string[]>) {
    for (const id of this.vault.keys.keys())
      if (!keys.has(id)) throw Error(keyError);
    if (!keys.size) throw Error(keyError);
    for (const [id, files] of keys) {
      let good = 0,
        backup: unknown;
      const copies = await batches(files, async (file) => {
        try {
          return await this.remote.get(file);
        } catch (e) {
          if (e instanceof SyntaxError) return null;
          throw e;
        }
      });
      for (const data of copies) {
        try {
          const key = await importKey(id, data);
          this.vault.keys.set(id, key);
          backup = data;
          good++;
        } catch {
          continue;
        }
      }
      if (!good) throw Error(keyError);
      if (good === 1) {
        const copy = await this.remote.create(
          prefix + "key.v2." + id + ".json",
          backup,
        );
        if (files.includes(copy)) throw Error(keyError);
        await importKey(id, await this.remote.get(copy));
      }
    }
  }

  async unlock(local: unknown, io?: CacheIO) {
    let { keys, records, cuts, snapshotFiles } = await this.inventory();
    const legacy = local !== undefined && localSchema.safeParse(local).success;
    if (!keys.size) {
      if (
        snapshotFiles.length ||
        cuts.length ||
        (local !== undefined && !legacy) ||
        records.some((r) => !r.legacy)
      )
        throw Error(keyError);
      const file = await newKey();
      const id = await this.remote.create(
        prefix + "key.v2." + file.keyId + ".json",
        file,
      );
      await importKey(file.keyId, await this.remote.get(id));
      // A second device may have created another usable key in parallel.
      keys = (await this.inventory()).keys;
      if (!keys.get(file.keyId)?.includes(id)) throw Error(keyError);
    }
    await this.loadKeys(keys);
    if (local === undefined) return empty();
    if (io && local && typeof local === "object" && "manifest" in local)
      return this.local.read(local.manifest, io, validateDoc);
    const data = legacy ? local : await this.vault.open("cache", local);
    return validateDoc(data);
  }

  async cache(doc: Doc) {
    const sealed = await this.vault.seal("cache", doc);
    if (
      JSON.stringify(await this.vault.open("cache", sealed)) !==
      JSON.stringify(doc)
    )
      throw Error(incomplete);
    return sealed;
  }

  private async scan(doc: Doc, force = false) {
    const { keys, records, cuts, bytes, snapshotFiles } =
      await this.inventory(force);
    await this.loadKeys(keys);
    const confirmed = new Set<string>();
    const markers = new Map<string, Revision>();
    const packs = await batches(cuts, async (f) => {
      const tag = fileTag(f);
      const prev = this.packs.get(tag);
      if (prev && f.version) return prev;
      const pack = z
        .array(revision)
        .min(1)
        .parse(await this.vault.open(f.slot, await this.remote.get(f.id)));
      if (f.version) this.packs.set(tag, pack);
      return pack;
    });
    for (const pack of packs)
      for (const r of pack) {
        if (r.value.type !== "pruned" || r.device !== "")
          throw Error(incomplete);
        if (markers.has(r.id)) applyStubs([r], markers);
        markers.set(r.id, r);
        confirmed.add(r.id);
      }
    const available = new Set(records.map((f) => f.change));
    if (
      doc.changes.some(
        (c) =>
          !markers.has(c.id) &&
          (c.value.type === "pruned" ||
            (!available.has(c.id) && !doc.pending.includes(c.id))),
      )
    )
      throw Error(missing);
    const snapshots = await this.snapshots.read(
      snapshotFiles,
      records,
      markers,
      this.verified,
    );
    const imported = await batches(records, async (file) => {
      const tag = fileTag(file);
      if (!file.legacy) confirmed.add(file.change);
      const known = this.verified.get(tag);
      if (known && file.version) return known;
      const raw = await this.remote.get(file.id);
      const decoded = file.legacy
        ? raw
        : await this.vault.open(file.change, raw);
      const item = revision.parse(decoded);
      // Old clients wrote canonical revision JSON. Never discard unknown fields.
      if (file.legacy && JSON.stringify(item) !== JSON.stringify(decoded))
        throw Error("旧形式に未対応の項目があります。元の記録を保持しました。");
      if (item.value.type === "pruned" || item.id !== file.change)
        throw Error("Drive の記録が一致しません。");
      if (!file.legacy) this.verified.set(tag, item);
      return item;
    });
    // Recover optional metadata stripped by the old cache schema only from
    // authenticated remote data. integrate still verifies all other fields.
    const links = new Map(
      imported.filter((r) => r.restoredFrom).map((r) => [r.id, r.restoredFrom]),
    );
    const local = doc.changes.map((c) =>
      !c.restoredFrom && links.has(c.id)
        ? { ...c, restoredFrom: links.get(c.id) }
        : c,
    );
    const merged = integrate(
      {
        ...doc,
        ...(bytes === undefined ? {} : { bytes }),
        changes: applyStubs(local, markers),
      },
      [...applyStubs(imported, markers), ...markers.values()],
      confirmed,
    );
    const times = new Map<string, number>();
    for (const f of records) {
      const t = Date.parse(f.createdTime ?? "");
      times.set(
        f.change,
        Math.max(times.get(f.change) ?? 0, Number.isFinite(t) ? t : Infinity),
      );
    }
    return {
      merged,
      snapshots,
      times,
      confirmed,
      legacy: records.filter((f) => f.legacy),
      obsolete: records.filter((f) => !f.legacy && markers.has(f.change)),
      markers,
    };
  }

  async sync(doc: Doc, purge?: string) {
    let scan = await this.scan(doc, !!purge);
    const writes = scan.merged.changes.filter((c) => !scan.confirmed.has(c.id));
    if (writes.length) {
      await batches(writes, async (item) => {
        const body = await this.vault.seal(item.id, item);
        await this.remote.create(prefix + "v2." + item.id + ".json", body);
      });
      scan = await this.scan(scan.merged);
    }
    this.requireComplete(scan);
    // Use network time for expiry. If unavailable, defer automatic cleanup.
    const now = await this.remote.clock().catch(() => 0);
    let targets = plan(scan.merged, now, purge, scan.times);
    if (targets.length && !purge) {
      scan = await this.scan(scan.merged, true);
      this.requireComplete(scan);
      targets = plan(scan.merged, now, undefined, scan.times);
    }
    if (targets.length) {
      for (let i = 0; i < targets.length; i += 500) {
        const part = targets.slice(i, i + 500);
        const id = crypto.randomUUID();
        const slot = "cut/" + id;
        const file = await this.remote.create(
          prefix + "cut.v3." + id + ".json",
          await this.vault.seal(slot, part),
        );
        const readback = await this.vault.open(
          slot,
          await this.remote.get(file),
        );
        if (JSON.stringify(readback) !== JSON.stringify(part))
          throw Error(incomplete);
      }
      scan = await this.scan(scan.merged, true);
      this.requireComplete(scan);
      if (targets.some((r) => !scan.markers.has(r.id))) throw Error(incomplete);
    }
    if (!targets.length && !scan.legacy.length && !scan.obsolete.length) {
      let built = false;
      try {
        built = await this.snapshots.build(
          scan.snapshots.uncovered,
          this.verified,
        );
      } catch {
        // A cache-write failure cannot invalidate already verified originals.
        // Reconcile any partial uploads below.
        built = true;
      }
      if (built) {
        scan = await this.scan(scan.merged);
        this.requireComplete(scan);
      }
    }
    // Never delete by name, only the exact verified immutable files. On interruption
    // the marker remains authoritative and the next sync finishes these removals.
    if (
      scan.legacy.length ||
      scan.obsolete.length ||
      scan.snapshots.obsolete.length
    ) {
      await batches(scan.snapshots.obsolete, async (f) =>
        this.remote.removeSnapshot(f.id),
      );
      for (const f of scan.obsolete) this.verified.delete(fileTag(f));
      await batches(scan.legacy, async (f) => this.remote.removeLegacy(f.id));
      await batches(scan.obsolete, async (f) => this.remote.removeBody(f.id));
      scan = await this.scan(scan.merged, true);
      this.requireComplete(scan);
      if (
        scan.obsolete.length ||
        scan.legacy.length ||
        scan.snapshots.obsolete.length
      )
        throw Error(incomplete);
    }
    return { ...scan.merged, last: Date.now() };
  }
  private requireComplete(scan: { merged: Doc; confirmed: Set<string> }) {
    if (
      scan.merged.pending.length ||
      scan.merged.changes.some((c) => !scan.confirmed.has(c.id))
    )
      throw Error(incomplete);
  }
}
