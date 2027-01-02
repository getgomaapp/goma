import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { extname } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
const root = await mkdtemp(tmpdir() + "/goma-e2e-");
execFileSync("npm", ["exec", "--", "vite", "build", "--outDir", root], {
  env: {
    ...process.env,
    VITE_GOOGLE_CLIENT_ID: "mock.apps.googleusercontent.com",
  },
  stdio: "pipe",
});
execFileSync("node", ["sw-build.mjs", root]);
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    if (!path.startsWith("/goma/")) throw Error();
    const file = path.slice(6) || "index.html";
    const content = await readFile(root + "/" + file);
    res.setHeader(
      "Content-Type",
      {
        ".webmanifest": "application/manifest+json",
        ".js": "application/javascript",
        ".html": "text/html",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".png": "image/png",
      }[extname(file)] || "text/plain",
    );
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ channel: "chrome" });
const files = new Map(),
  errors = [];
let wrong = false,
  verified = true,
  scopeGranted = true,
  unauthorized = false;
let driveRequests = 0;
const records = () =>
  [...files.values()].filter((f) => f.name.startsWith("goma.predictions.v2."));
const keyFiles = () =>
  [...files.values()].filter((f) =>
    f.name.startsWith("goma.predictions.key.v2."),
  );
const fakeToken = "goma-mock-token-only";
const storage = async (page) =>
  JSON.stringify(await page.context().storageState({ indexedDB: true }));
const url = "http://127.0.0.1:" + server.address().port + "/goma/";
async function open(reverse = false) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(6000);
  await page.exposeFunction("reportPolicyViolation", (directive) => {
    errors.push(new Error("Unexpected CSP violation: " + directive));
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) =>
      window.reportPolicyViolation(
        [
          event.effectiveDirective,
          event.blockedURI,
          event.sourceFile,
          event.lineNumber,
          event.columnNumber,
        ].join(" "),
      ),
    );
  });
  page.on("pageerror", (e) => {
    errors.push(e);
    console.log(e);
  });
  // Keep even unexpected requests local to the fixture.
  await page.route("**/*", (r) => {
    if (r.request().url().startsWith(url)) return r.continue();
    errors.push(new Error("Unexpected external request"));
    return r.abort();
  });
  await page.route("https://accounts.google.com/gsi/client", (r) =>
    r.fulfill({
      contentType: "application/javascript",
      body: `window.google={accounts:{oauth2:{initTokenClient:c=>({requestAccessToken(){c.callback({access_token:'${fakeToken}',expires_in:3600,scope:${scopeGranted ? "c.scope" : JSON.stringify("openid email")}})}})}}}`,
    }),
  );
  await page.route("https://openidconnect.googleapis.com/**", (r) =>
    r.fulfill({
      json: {
        sub: wrong ? "other" : "test",
        email: "tester@example.com",
        email_verified: verified,
      },
    }),
  );
  const previous = new Map();
  let cursor = 0;
  await page.route("https://www.googleapis.com/**", (r) => {
    const req = r.request(),
      uri = new URL(req.url());
    driveRequests++;
    assert.equal(req.headers().authorization, "Bearer " + fakeToken);
    assert.ok(!req.url().includes(fakeToken));
    if (unauthorized) return r.fulfill({ status: 401, json: { error: {} } });
    if (uri.pathname === "/drive/v3/changes/startPageToken") {
      previous.clear();
      for (const [id, f] of files) previous.set(id, f);
      return r.fulfill({ json: { startPageToken: String(++cursor) } });
    }
    if (uri.pathname === "/drive/v3/changes") {
      assert.equal(uri.searchParams.get("spaces"), "appDataFolder");
      assert.equal(uri.searchParams.get("pageToken"), String(cursor));
      const changes = [];
      for (const [id, f] of files)
        if (previous.get(id) !== f)
          changes.push({
            fileId: id,
            file: {
              id,
              name: f.name,
              size: String(JSON.stringify(f.data).length),
              version: "1",
              createdTime: new Date().toISOString(),
            },
          });
      for (const id of previous.keys())
        if (!files.has(id)) changes.push({ fileId: id, removed: true });
      previous.clear();
      for (const [id, f] of files) previous.set(id, f);
      return r.fulfill({
        json: { changes, newStartPageToken: String(++cursor) },
      });
    }
    if (uri.pathname === "/drive/v3/files")
      assert.equal(uri.searchParams.get("spaces"), "appDataFolder");
    if (req.method() === "POST") {
      const raw = req.postDataBuffer().toString().split("\r\n");
      const meta = JSON.parse(raw[3]),
        data = JSON.parse(raw[7]);
      if (
        !req.headers()["content-type"].startsWith("multipart/related") ||
        meta.parents[0] !== "appDataFolder"
      )
        throw Error("invalid Drive upload");
      const id = crypto.randomUUID();
      files.set(id, { id, name: meta.name, data });
      return r.fulfill({ json: { id } });
    }
    if (req.method() === "DELETE") {
      const id = uri.pathname.split("/").pop();
      assert.match(files.get(id).name, /predictions\.v2\./);
      files.delete(id);
      return r.fulfill({ status: 204 });
    }
    if (uri.searchParams.has("spaces"))
      return r.fulfill({
        json: {
          files: (reverse
            ? [...files.values()].reverse()
            : [...files.values()]
          ).map(({ id, name, data }) => ({
            id,
            name,
            version: "1",
            size: String(JSON.stringify(data).length),
            createdTime: new Date().toISOString(),
          })),
        },
      });
    return r.fulfill({ json: files.get(uri.pathname.split("/").pop()).data });
  });
  await page.goto(url);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await expect(page.getByText("ローカルで動作確認")).toHaveCount(0);
  const click = (name) => page.getByRole("button", { name }).first().click();
  await click("Google でログイン");
  return { page, click };
}
async function checkBrowserPolicy() {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const external = [];
  await page.route("**/*", (route) => {
    const target = route.request().url();
    if (target.startsWith(url)) return route.continue();
    external.push(target);
    return route.abort();
  });

  // A framed app must not start sign-in or load the Google SDK.
  const host = new URL("/host", url).href;
  await page.route(host, (r) =>
    r.fulfill({
      contentType: "text/html",
      body: `<iframe src="${url}"></iframe>`,
    }),
  );
  await page.goto(host);
  const frame = page.frameLocator("iframe");
  await expect(
    frame.getByText("goma はブラウザで直接開いてください。"),
  ).toBeVisible();
  await expect(frame.getByRole("button")).toHaveCount(0);
  assert.deepEqual(external, []);

  // Use a local fixture and observe browser enforcement, not just meta text.
  await page.route("https://accounts.google.com/gsi/client", (route) =>
    route.fulfill({ contentType: "application/javascript", body: "" }),
  );
  await page.goto(url);
  await expect(
    page.getByRole("button", { name: "Google でログイン" }),
  ).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.context().setOffline(true);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Google でログイン" }),
  ).toBeVisible();
  await page.context().setOffline(false);
  for (const file of ["", "privacy.html"]) {
    if (file) await page.goto(url + file);
    await expect(page.locator('link[rel="stylesheet"]').first()).toHaveCount(1);
    assert.ok(await page.evaluate(() => document.styleSheets.length > 0));
    await page.evaluate(() => {
      window.blocked = [];
      document.addEventListener("securitypolicyviolation", (e) =>
        window.blocked.push(e.effectiveDirective),
      );
      const inline = document.createElement("script");
      inline.textContent = "/* inert test */";
      document.head.append(inline);
      const script = document.createElement("script");
      script.src = "https://blocked.invalid/fixture.js";
      document.head.append(script);
      void fetch("https://blocked.invalid/fixture").catch(() => {});
    });
    await page.waitForFunction(
      () =>
        window.blocked.filter((d) => d === "script-src-elem").length === 2 &&
        window.blocked.includes("connect-src"),
    );
  }
  assert.deepEqual(external, []);
  await page.close();
  console.log(
    "CSP enforcement, embedded UI guard, styles and offline startup OK",
  );
}
try {
  await checkBrowserPolicy();
  verified = false;
  const unverified = await open();
  await expect(unverified.page.getByRole("alert")).toContainText("確認済み");
  await unverified.page.close();
  verified = true;
  scopeGranted = false;
  const denied = await open();
  await denied.click("Google Drive に接続する");
  await expect(denied.page.getByRole("alert")).toContainText(
    "許可が完了していません",
  );
  await denied.page.close();
  scopeGranted = true;
  const a = await open(),
    { click, page } = a;
  wrong = true;
  await click("Google Drive に接続する");
  await page.getByText(/アカウントが違います/).waitFor();
  assert.equal(driveRequests, 0);
  wrong = false;
  await click("Google Drive に接続する");
  await click("初めて使う");
  await click("予想アプリ");
  await click("予想する");
  await click("カスタマイズ予想グループを編集");
  await page.getByLabel("グループ名").fill("同期グループ");
  await click("グループを作成");
  await click("予想の選択に戻る");
  await expect.poll(() => records().length).toBe(1);
  await click("カスタマイズ予想");
  const question = "テスト <b>見出し</b>";
  await page.locator("input:not([type])").fill(question);
  await page.locator("textarea").fill("同期 1");
  unauthorized = true;
  await click("予想を保存する");
  await click(/→/);
  await expect(page.getByRole("alert")).toContainText("再接続");
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeDisabled();
  assert.equal(records().length, 1);
  const pending = await storage(page);
  assert.equal(keyFiles().length, 2);
  assert.ok(pending.includes("ciphertext"));
  assert.ok(!pending.includes("同期 1") && !pending.includes(question));
  for (const f of keyFiles()) assert.ok(!pending.includes(f.data.material));
  assert.ok(!pending.includes(fakeToken));
  unauthorized = false;
  await click("Google Drive に再接続");
  await expect(
    page.getByRole("heading", { name: "すべて同期済み" }),
  ).toBeVisible();
  await click("戻る");
  await click("予想アプリ");
  await expect.poll(() => records().length).toBe(2);
  const b = await open();
  await b.click("Google Drive に接続する");
  await b.click("ホームへ");
  await b.click("予想アプリ");
  await b.click("未判定の予想を見る");
  await expect(b.page.getByRole("heading", { name: question })).toBeVisible();
  await b.click("テスト");
  await expect(b.page.locator("select option:checked")).toHaveText(
    "同期グループ",
  );
  await b.page.locator("textarea").fill("同期 2");
  await b.click("変更を保存する");
  await expect.poll(() => records().length).toBe(3);

  await click("未判定の予想を見る");
  await click("テスト");
  await page.locator("textarea").fill("同期 3");
  await click("変更を保存する");
  await expect.poll(() => records().length).toBe(4);
  await click(/未同期/);
  await click(/競合を比較/);
  await expect(page.getByText("同期 2")).toBeVisible();
  await expect(page.getByText("同期 3")).toBeVisible();
  await click("両方残す");
  await click("別々に保存する");
  await expect.poll(() => records().length).toBe(6);
  await expect(
    page.getByRole("heading", { name: "すべて同期済み" }),
  ).toBeVisible();
  // Restore the same two answers in opposite Drive listing orders.
  const orders = [];
  for (const reverse of [false, true]) {
    const client = await open(reverse);
    await client.click("Google Drive に接続する");
    await client.click("ホームへ");
    await client.click("予想アプリ");
    await client.click("未判定の予想を見る");
    const answers = client.page.locator(".excerpt");
    await expect(answers).toHaveCount(2);
    orders.push(await answers.allTextContents());
    await client.page.close();
  }
  assert.deepEqual([...orders[0]].sort(), ["同期 2", "同期 3"]);
  assert.deepEqual(orders[0], orders[1]);
  const before = await storage(page);
  assert.ok(before.includes("ciphertext") && !before.includes(fakeToken));
  for (const value of [
    question,
    "同期 1",
    "同期 2",
    "同期 3",
    ...keyFiles().map((f) => f.data.material),
  ]) {
    assert.ok(!before.includes(value));
    assert.ok(!JSON.stringify(records()).includes(value));
  }
  assert.ok(
    records().every((f) => f.data.ciphertext && f.data.iv && f.data.keyId),
  );
  // A failed unlock must not clear IndexedDB on the account selection screen.
  await page.reload();
  const copies = keyFiles();
  for (const file of copies) files.delete(file.id);
  await click("Google でログイン");
  await click("Google Drive に接続する");
  await expect(page.getByRole("alert")).toContainText("暗号鍵");
  await click("アカウントを選び直す");
  assert.equal(keyFiles().length, 0);
  assert.ok((await storage(page)).includes("ciphertext"));
  files.set(copies[0].id, copies[0]);
  await click("Google でログイン");
  await click("Google Drive に接続する");
  await click("ホームへ");
  assert.equal(keyFiles().length, 2);
  await click("予想アプリ");
  async function discard() {
    await click("未判定の予想を見る");
    await click(/同期 2/);
    await click("この予想を削除");
    await click("削除する");
    await click("ゴミ箱と保存容量");
    await expect(page.getByRole("button", { name: "完全削除" })).toBeEnabled();
    await expect(page.getByText(/^[0-9.]+ (KB|B|MB)$/)).toBeVisible();
  }
  await discard();
  await click("復元する");
  await expect(page.getByText("予想を復元しました。")).toBeVisible();
  await click("戻る");
  await expect(
    page.getByRole("heading", { name: "すべて同期済み" }),
  ).toBeVisible();
  await click("戻る");
  await click("予想アプリ");
  await discard();
  await click("完全削除");
  await click("キャンセル");
  await click("完全削除");
  await click("完全に削除する");
  await expect(page.getByText("完全に削除しました。")).toBeVisible();
  await expect(page.getByText("ゴミ箱は空です。")).toBeVisible();
  assert.ok(
    [...files.values()].some(
      (f) => f.name.includes(".cut.v3.") && f.data.ciphertext,
    ),
  );
  const fresh = await open(true);
  for (const label of [
    "Google Drive に接続する",
    "ホームへ",
    "予想アプリ",
    "未判定の予想を見る",
  ])
    await fresh.click(label);
  await expect(fresh.page.locator(".excerpt")).toHaveText(["同期 3"]);
  // Advance the trusted sync clock on this fixture only, without changing the OS.
  await fresh.click(/同期 3/);
  await fresh.click("この予想を削除");
  await fresh.click("削除する");
  await fresh.click("ゴミ箱と保存容量");
  await expect(
    fresh.page.getByRole("button", { name: "完全削除" }),
  ).toBeEnabled();
  await fresh.click("戻る");
  await fresh.page.route(url + "index.html", (r) =>
    r.fulfill({
      status: 200,
      headers: { date: new Date(Date.now() + 31 * 86400000).toUTCString() },
    }),
  );
  await fresh.click("同期状態を再確認");
  await expect(
    fresh.page.getByRole("heading", { name: "すべて同期済み" }),
  ).toBeVisible();
  await fresh.click("ゴミ箱と保存容量");
  await expect(fresh.page.getByText("ゴミ箱は空です。")).toBeVisible();
  await fresh.page.close();
  await click("戻る");
  console.log("Drive size, trash, restore, purge, clean-device recovery OK");
  await click("ログアウト");
  await click("ログアウトする");
  await expect(
    page.getByRole("button", { name: "Google でログイン" }),
  ).toBeVisible();
  const after = await storage(page);
  assert.ok(!after.includes("ciphertext"));
  assert.ok(
    !after.includes(question) &&
      !after.includes("同期 1") &&
      !after.includes("同期 3"),
  );
  assert.ok(!after.includes(fakeToken));
  console.log(
    "Unverified account, denied scope, account mismatch, 401 recovery and logout storage checks OK",
  );
  if (errors.length) throw errors[0];
  console.log(
    "Production subpath, login, sync, restore, conflict resolution, logout OK",
  );
} finally {
  await browser.close();
  server.close();
  await rm(root, { recursive: true, force: true });
}
