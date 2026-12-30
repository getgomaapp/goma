import type { FileInfo } from "./vault-sync.ts";

const prefix = "goma.predictions.";
const fields = "id,name,version,size,createdTime,trashed";
type RequestFn = (path: string) => Promise<any>;
const incomplete = "Drive の変更一覧を確認できません。再同期してください。";

// Cursor and index always advance together. A new session starts with a full inventory.
export class DriveIndex {
  private request: RequestFn;
  private cursor = "";
  private files = new Map<string, FileInfo>();
  private expires = 0;
  private expected = new Map<string, boolean>();
  constructor(request: RequestFn) {
    this.request = request;
  }
  expect(id: string, present: boolean) {
    this.expected.set(id, present);
  }
  private check(files: Map<string, FileInfo>) {
    for (const [id, present] of this.expected)
      if (files.has(id) !== present) throw Error(incomplete);
    this.expected.clear();
  }
  private async changes(files: Map<string, FileInfo>, cursor: string) {
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const q = new URLSearchParams({
        spaces: "appDataFolder",
        pageToken: cursor,
        pageSize: "1000",
        includeRemoved: "true",
        fields:
          "nextPageToken,newStartPageToken,changes(fileId,removed,file(" +
          fields +
          "))",
      });
      const page = await this.request("drive/v3/changes?" + q);
      if (!Array.isArray(page.changes)) throw Error(incomplete);
      for (const { fileId, removed, file } of page.changes) {
        if (!fileId) throw Error(incomplete);
        if (removed || file?.trashed) {
          files.delete(fileId);
          continue;
        }
        if (!file?.name || file.id !== fileId || !file.version)
          throw Error(incomplete);
        if (file.name.startsWith(prefix)) files.set(fileId, file);
        else files.delete(fileId);
      }
      if (!page.nextPageToken && page.newStartPageToken)
        return String(page.newStartPageToken);
      cursor = page.nextPageToken;
    }
    throw Error(incomplete);
  }
  async list(force = false): Promise<FileInfo[]> {
    if (!force && this.cursor && performance.now() < this.expires) {
      const next = new Map(this.files);
      try {
        const token = await this.changes(next, this.cursor);
        this.check(next);
        this.files = next;
        this.cursor = token;
        return [...next.values()];
      } catch {
        this.cursor = "";
      } // Retry from source on a rejected/incomplete page.
    }
    this.cursor = "";
    const files = new Map<string, FileInfo>();
    let cursor = await this.request("drive/v3/changes/startPageToken")
      .then((p) => p.startPageToken)
      .catch(() => "");
    let token = "";
    const seen = new Set<string>();
    do {
      if (seen.has(token)) throw Error(incomplete);
      seen.add(token);
      const q = new URLSearchParams({
        spaces: "appDataFolder",
        q: "trashed = false and name contains '" + prefix + "'",
        fields: "nextPageToken,incompleteSearch,files(" + fields + ")",
        pageSize: "1000",
        ...(token ? { pageToken: token } : {}),
      });
      const page = await this.request("drive/v3/files?" + q);
      if (page.incompleteSearch || !Array.isArray(page.files))
        throw Error(incomplete);
      for (const file of page.files) {
        if (!file.id || !file.name) throw Error(incomplete);
        files.set(file.id, file);
      }
      token = page.nextPageToken;
    } while (token);
    // Replay writes concurrent with enumeration before publishing the index.
    if (cursor) {
      const next = new Map(files);
      try {
        cursor = await this.changes(next, cursor);
        files.clear();
        for (const [id, file] of next) files.set(id, file);
      } catch {
        cursor = "";
      }
    }
    // A write that went missing must be checked by EncryptedStore against the
    // verified revisions. Drop the hint after this full scan so retry is possible.
    try {
      this.check(files);
    } finally {
      this.expected.clear();
    }
    this.files = files;
    this.cursor = cursor;
    this.expires = performance.now() + 900000;
    return [...files.values()];
  }
}
