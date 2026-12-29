import { openDB } from "idb";
import { plan, applyStubs } from "./retention.ts";
import { empty, type Doc } from "./model.ts";
import { EncryptedStore, type Remote } from "./vault-sync.ts";
export type Account = { sub: string; email: string };
export const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
export const sandbox =
  import.meta.env.DEV &&
  !clientId &&
  ["localhost", "127.0.0.1"].includes(location.hostname);
const scope = "https://www.googleapis.com/auth/drive.appdata";
let token = "",
  expires = 0;
let storage: EncryptedStore | undefined;
function expireToken() {
  token = "";
  expires = 0;
}
export function forget() {
  expireToken();
  storage = undefined;
}
export const expired = () => !sandbox && Date.now() >= expires;
type Token = {
  access_token: string;
  expires_in: number;
  scope: string;
  error?: string;
};
type Google = {
  accounts: {
    oauth2: { initTokenClient(config: object): { requestAccessToken(): void } };
  };
};
export function authorize(user?: Account, drive = false): Promise<Account> {
  if (sandbox)
    return Promise.resolve({ email: "local@example.com", sub: "demo" });
  const g = (window as Window & { google?: Google }).google;
  return new Promise((ok, fail) => {
    if (!g || !clientId)
      return fail(
        Error(
          "Google の接続準備ができていません。通信を確認して再度お試しください。",
        ),
      );
    const bad = () =>
      fail(
        Error(
          "Google の許可が完了していません。ポップアップを許可してください。",
        ),
      );
    g.accounts.oauth2
      .initTokenClient({
        client_id: clientId,
        scope: "openid email" + (drive ? " " + scope : ""),
        include_granted_scopes: false,
        prompt: user ? "" : "select_account",
        login_hint: user?.email,
        error_callback: bad,
        callback: async (t: Token) => {
          try {
            if (
              !t.access_token ||
              t.error ||
              (drive && !t.scope?.split(" ").includes(scope))
            )
              return bad();
            const r = await fetch(
              "https://openidconnect.googleapis.com/v1/userinfo",
              {
                headers: { Authorization: "Bearer " + t.access_token },
                cache: "no-store",
              },
            );
            if (!r.ok) throw Error("アカウントを確認できません。");
            const { sub, email, email_verified } = await r.json();
            if (!sub || !email || !email_verified)
              throw Error("確認済みの Google アカウントが必要です。");
            if (user && sub !== user.sub)
              throw Error(
                "アカウントが違います。" +
                  user.email +
                  " を選び直してください。別の Drive には送信していません。",
              );
            if (drive) {
              token = t.access_token;
              expires = Date.now() + (Number(t.expires_in) - 60) * 1000;
            }
            ok({ sub, email });
          } catch (e) {
            fail(e);
          }
        },
      })
      .requestAccessToken();
  });
}
const db = openDB("goma-" + import.meta.env.BASE_URL, 1, {
  upgrade(d) {
    d.createObjectStore("accounts");
  },
});
const key = (u: Account) => u.sub + ":predictions";
export async function read(u: Account): Promise<Doc> {
  const local = await (await db).get("accounts", key(u));
  if (sandbox) return local ?? empty();
  const next = new EncryptedStore(u.sub, remote);
  const doc = await next.unlock(local);
  storage = next;
  return doc;
}
export async function store(u: Account, d: Doc) {
  if (!sandbox && storage?.account !== u.sub)
    throw Error("暗号鍵のアカウントが一致しません。");
  const value = sandbox ? d : await storage!.cache(d);
  await (await db).put("accounts", value, key(u));
}
export async function clear(u: Account) {
  await (await db).delete("accounts", key(u));
}
async function api(path: string, body?: Blob, remove = false) {
  if (expired()) throw Error("Google Drive に再接続してください。");
  const r = await fetch("https://www.googleapis.com/" + path, {
    method: remove ? "DELETE" : body ? "POST" : "GET",
    body,
    headers: { Authorization: "Bearer " + token },
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  });
  if (remove && (r.ok || r.status === 404)) return;
  if (!r.ok) {
    const reason = (await r.json().catch(() => null))?.error?.errors?.[0]
      ?.reason;
    if (r.status === 401 || reason === "insufficientPermissions") {
      expireToken();
      throw Error("Google Drive に再接続してください。");
    }
    if (reason === "storageQuotaExceeded")
      throw Error(
        "Drive の空き容量が足りません。空きを作ってから再試行してください。",
      );
    throw Error(
      "Google Drive と通信できません。設定と接続をご確認ください。(" +
        r.status +
        ")",
    );
  }
  return r.json();
}
const remote: Remote = {
  async list() {
    const files = [];
    let pageToken = "";
    do {
      const params = new URLSearchParams({
        spaces: "appDataFolder",
        q: "trashed = false and name contains 'goma.predictions.'",
        fields:
          "nextPageToken,incompleteSearch,files(id,name,version,size,createdTime)",
        pageSize: "100",
        ...(pageToken ? { pageToken } : {}),
      });
      const page = await api("drive/v3/files?" + params);
      if (page.incompleteSearch || !Array.isArray(page.files))
        throw Error("記録の確認が完了していません。");
      for (const file of page.files) {
        if (!file.id || !file.name)
          throw Error("Drive のファイルを確認できません。");
        files.push(file);
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  },
  get: (id) => api("drive/v3/files/" + encodeURIComponent(id) + "?alt=media"),
  async clock() {
    const r = await fetch(new URL("index.html", document.baseURI), {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    const time = Date.parse(r.headers.get("date") ?? "");
    return r.ok && Number.isFinite(time) ? time : 0;
  },
  removeBody: (id) =>
    api("drive/v3/files/" + encodeURIComponent(id), undefined, true),
  removeLegacy: (id) =>
    api("drive/v3/files/" + encodeURIComponent(id), undefined, true),
  async create(name, data) {
    const boundary = "goma_" + crypto.randomUUID();
    const part = (value: unknown) =>
      "--" +
      boundary +
      "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
      JSON.stringify(value) +
      "\r\n";
    const body = new Blob(
      [
        part({ name, parents: ["appDataFolder"] }),
        part(data),
        "--" + boundary + "--\r\n",
      ],
      { type: "multipart/related; boundary=" + boundary },
    );
    const file = await api(
      "upload/drive/v3/files?uploadType=multipart&fields=id",
      body,
    );
    if (!file.id) throw Error("保存を確認できません。");
    return file.id;
  },
};
export async function syncDrive(u: Account, doc: Doc, purge?: string) {
  if (sandbox) {
    const d = { ...doc, pending: [], last: Date.now() };
    const targets = plan(d, d.last, purge);
    return {
      ...d,
      changes: applyStubs(d.changes, new Map(targets.map((r) => [r.id, r]))),
    };
  }
  if (storage?.account !== u.sub)
    throw Error("暗号鍵のアカウントが一致しません。");
  return storage.sync(doc, purge);
}
