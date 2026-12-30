import { z } from "zod";
import { app, type Vault } from "./encryption.ts";
import { revision, type Revision } from "./model.ts";
import type { FileInfo, Remote } from "./vault-sync.ts";

export type Source = FileInfo & { change: string; legacy: boolean };
export type Snapshot = FileInfo & { slot: string };
export const tag = (f: FileInfo) => JSON.stringify([f.id, f.version, f.name]);
const schema = z
  .array(z.object({ file: z.string(), version: z.string(), item: revision }))
  .min(1)
  .max(500);
type Pack = z.infer<typeof schema>;
export async function batches<T, U>(items: T[], fn: (item: T) => Promise<U>) {
  const result: U[] = [];
  for (let i = 0; i < items.length; i += 5) {
    const batch = await Promise.allSettled(items.slice(i, i + 5).map(fn));
    for (const r of batch) {
      if (r.status === "rejected") throw r.reason;
      result.push(r.value);
    }
  }
  return result;
}

// Derived acceleration files only. Original Drive revisions remain authoritative.
export class Snapshots {
  private cached = new Map<string, Pack>();
  private remote: Remote;
  private vault: Vault;
  constructor(remote: Remote, vault: Vault) {
    this.remote = remote;
    this.vault = vault;
  }
  async read(
    snapshots: Snapshot[],
    sources: Source[],
    markers: Map<string, Revision>,
    verified: Map<string, Revision>,
  ) {
    const current = new Map(sources.map((f) => [f.id, f]));
    const covered = new Set<string>(),
      obsolete: Snapshot[] = [];
    const live = new Set(snapshots.map(tag));
    for (const k of this.cached.keys()) if (!live.has(k)) this.cached.delete(k);
    const packs = await batches(snapshots, async (f) => {
      const hit = this.cached.get(tag(f));
      if (hit && f.version) return hit;
      const raw = await this.remote.get(f.id).catch((error) => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
      try {
        const data = schema.parse(await this.vault.open(f.slot, raw));
        if (f.version) this.cached.set(tag(f), data);
        return data;
      } catch {
        return null;
      }
    });
    for (const [i, pack] of packs.entries()) {
      let stale = !pack;
      const valid: string[] = [];
      for (const { file, version, item } of pack ?? []) {
        const f = current.get(file);
        if (!f && !markers.has(item.id))
          throw Error(
            "スナップショットの元の記録がありません。同期を停止しました。",
          );
        if (
          !f ||
          f.legacy ||
          !version ||
          version !== f.version ||
          f.change !== item.id ||
          markers.has(item.id) ||
          item.value.type === "pruned"
        ) {
          stale = true;
          continue;
        }
        const key = tag(f);
        const prior = verified.get(key);
        if (
          prior &&
          prior !== item &&
          JSON.stringify(prior) !== JSON.stringify(item)
        )
          throw Error("保存内容が一致しません。");
        if (!prior) verified.set(key, item);
        valid.push(file);
      }
      if (stale || valid.every((id) => covered.has(id)))
        obsolete.push(snapshots[i]);
      else for (const id of valid) covered.add(id);
    }
    return {
      obsolete,
      uncovered: sources.filter(
        (f) =>
          !f.legacy &&
          f.version &&
          !markers.has(f.change) &&
          !covered.has(f.id),
      ),
    };
  }
  async build(files: Source[], verified: Map<string, Revision>) {
    if (files.length < 100) return false;
    const groups: Pack[] = [];
    let pack: Pack = [],
      size = 0;
    for (const f of files) {
      const item = verified.get(tag(f));
      if (!item) continue;
      const row = { file: f.id, version: f.version, item };
      const bytes = new TextEncoder().encode(JSON.stringify(row)).length;
      if (bytes > 2500000) continue;
      if (pack.length >= 500 || size + bytes > 2500000) {
        groups.push(pack);
        pack = [];
        size = 0;
      }
      pack.push(row);
      size += bytes;
    }
    if (pack.length) groups.push(pack);
    await batches(groups, async (part) => {
      const id = crypto.randomUUID(),
        slot = "snapshot/" + id;
      const file = await this.remote.create(
        "goma." + app + ".snapshot.v4." + id + ".json",
        await this.vault.seal(slot, part),
      );
      const copy = await this.vault.open(slot, await this.remote.get(file));
      if (JSON.stringify(copy) !== JSON.stringify(part))
        throw Error("スナップショットの検証に失敗しました。");
    });
    return !!groups.length;
  }
}
