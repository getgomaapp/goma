import { openDB } from "idb";
import {
  empty,
  integrate,
  revision,
  type Doc,
  type Revision,
} from "./model.ts";
export type Account = { sub: string; email: string };
export const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
export const sandbox =
  import.meta.env.DEV &&
  !clientId &&
  ["localhost", "127.0.0.1"].includes(location.hostname);
const scope = "https://www.googleapis.com/auth/drive.appdata";
let token = "",
  expires = 0;
export function forget() {
  token = "";
  expires = 0;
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
  return (await (await db).get("accounts", key(u))) ?? empty();
}
export async function store(u: Account, d: Doc) {
  await (await db).put("accounts", d, key(u));
}
export async function clear(u: Account) {
  await (await db).delete("accounts", key(u));
}
async function api(path: string, body?: Blob) {
  if (expired()) throw Error("Google Drive に再接続してください。");
  const r = await fetch("https://www.googleapis.com/" + path, {
    method: body ? "POST" : "GET",
    body,
    headers: { Authorization: "Bearer " + token },
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) {
    const reason = (await r.json().catch(() => null))?.error?.errors?.[0]
      ?.reason;
    if (r.status === 401 || reason === "insufficientPermissions") {
      forget();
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
const prefix = "goma.predictions.v1.";
async function scan(doc: Doc) {
  const files = new Map<string, string>();
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      spaces: "appDataFolder",
      q: "trashed = false and name contains 'goma.predictions.'",
      fields: "nextPageToken,incompleteSearch,files(id,name)",
      pageSize: "100",
      ...(pageToken ? { pageToken } : {}),
    });
    const page = await api("drive/v3/files?" + params);
    if (page.incompleteSearch || !Array.isArray(page.files))
      throw Error("記録の確認が完了していません。");
    for (const f of page.files) {
      if (!f.name.startsWith(prefix) || !f.name.endsWith(".json"))
        throw Error("未対応の保存形式です。アプリを更新してください。");
      files.set(f.name.slice(prefix.length, -5), f.id);
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  const known = new Set(doc.changes.map((c) => c.id));
  const missing = [...files].filter(([id]) => !known.has(id));
  const imported: Revision[] = [];
  for (let i = 0; i < missing.length; i += 5) {
    imported.push(
      ...(await Promise.all(
        missing.slice(i, i + 5).map(async ([id, file]) => {
          const value = revision.parse(
            await api(
              "drive/v3/files/" + encodeURIComponent(file) + "?alt=media",
            ),
          );
          if (id !== value.id) throw Error("Drive の記録が一致しません。");
          return value;
        }),
      )),
    );
  }
  if (doc.changes.some((c) => !files.has(c.id) && !doc.pending.includes(c.id)))
    throw Error("以前の Drive の記録が見つかりません。上書きを停止しました。");
  return integrate(doc, imported, new Set(files.keys()));
}
export async function syncDrive(doc: Doc) {
  if (sandbox) return { ...doc, pending: [], last: Date.now() };
  let updated = await scan(doc);
  const changes = updated.changes.filter((c) => updated.pending.includes(c.id));
  for (const c of changes) {
    const boundary = "goma_" + crypto.randomUUID();
    const part = (value: unknown) =>
      "--" +
      boundary +
      "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
      JSON.stringify(value) +
      "\r\n";
    const body = new Blob(
      [
        part({ name: prefix + c.id + ".json", parents: ["appDataFolder"] }),
        part(c),
        "--" + boundary + "--\r\n",
      ],
      { type: "multipart/related; boundary=" + boundary },
    );
    const file = await api(
      "upload/drive/v3/files?uploadType=multipart&fields=id",
      body,
    );
    if (!file.id) throw Error("保存を確認できません。");
  }
  if (changes.length) updated = await scan(updated);
  if (updated.pending.length)
    throw Error("送信結果を確認中です。しばらくして再試行してください。");
  return { ...updated, last: Date.now() };
}
