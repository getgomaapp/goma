import { z } from "zod";
import type { Vault, Envelope } from "./encryption.ts";
import type { Doc, Revision } from "./model.ts";

const header = z.object({
  parts: z.array(z.string().uuid()),
  count: z.number().int().nonnegative(),
});
const bad =
  "端末の保存内容を確認できません。サイトデータを消さずに再接続してください。";
const chunk = 100;
export type CacheIO = {
  read: (ids: string[]) => Promise<unknown[]>;
  write: (
    manifest: Envelope,
    changed: Map<string, Envelope>,
    old: string[],
  ) => Promise<void>;
};

// The encrypted manifest and all changed parts are committed in one IndexedDB
// transaction. Fresh IDs prevent a stale part from passing authentication.
export class LocalCache {
  private vault: Vault;
  private ids: string[] = [];
  private previous: Revision[] = [];
  constructor(vault: Vault) {
    this.vault = vault;
  }
  async read(raw: unknown, io: CacheIO, validate: (x: unknown) => Doc) {
    const info = await this.vault.open("manifest/1", raw);
    const { parts, count } = header.parse(info);
    if (
      new Set(parts).size !== parts.length ||
      parts.length !== Math.ceil(count / chunk)
    )
      throw Error(bad);
    const data = await io.read(parts);
    const rows = await Promise.all(
      parts.map(async (id, i) => {
        const part = await this.vault.open("local/" + id, data[i]);
        if (
          !Array.isArray(part) ||
          part.length !== Math.min(chunk, count - i * chunk)
        )
          throw Error(bad);
        return part;
      }),
    );
    const doc = validate({ ...(info as object), changes: rows.flat() });
    this.ids = parts;
    this.previous = doc.changes;
    return doc;
  }
  private async checked(slot: string, value: unknown) {
    const box = await this.vault.seal(slot, value);
    if (
      JSON.stringify(await this.vault.open(slot, box)) !== JSON.stringify(value)
    )
      throw Error(bad);
    return box;
  }
  async write(doc: Doc, io: CacheIO) {
    const { changes, ...state } = doc;
    const changed = new Map<string, Envelope>();
    const parts = await Promise.all(
      Array.from(
        { length: Math.ceil(changes.length / chunk) },
        async (_, i) => {
          const start = i * chunk,
            values = changes.slice(start, start + chunk);
          if (
            this.ids[i] &&
            values.length === Math.min(chunk, this.previous.length - start) &&
            values.every((r, j) => r === this.previous[start + j])
          )
            return this.ids[i];
          const id = crypto.randomUUID();
          changed.set(id, await this.checked("local/" + id, values));
          return id;
        },
      ),
    );
    const manifest = await this.checked("manifest/1", {
      ...state,
      parts,
      count: changes.length,
    });
    await io.write(
      manifest,
      changed,
      this.ids.filter((id, i) => parts[i] !== id),
    );
    this.ids = parts;
    this.previous = changes;
  }
}
