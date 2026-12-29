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
let wrong = false;
const url = "http://127.0.0.1:" + server.address().port + "/goma/";
async function open(reverse = false) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  page.setDefaultTimeout(4500);
  page.on("pageerror", (e) => {
    errors.push(e);
    console.log(e);
  });
  await page.route("https://accounts.google.com/gsi/client", (r) =>
    r.fulfill({
      contentType: "application/javascript",
      body: `window.google={accounts:{oauth2:{initTokenClient:c=>({requestAccessToken(){c.callback({access_token:'mock',expires_in:3600,scope:c.scope})}})}}}`,
    }),
  );
  await page.route("https://openidconnect.googleapis.com/**", (r) =>
    r.fulfill({
      json: {
        sub: wrong ? "other" : "test",
        email: "tester@example.com",
        email_verified: true,
      },
    }),
  );
  await page.route("https://www.googleapis.com/**", (r) => {
    const req = r.request(),
      uri = new URL(req.url());
    if (req.method() === "POST") {
      const raw = req.postDataBuffer().toString().split("\r\n");
      const meta = JSON.parse(raw[3]),
        data = JSON.parse(raw[7]);
      if (
        !req.headers()["content-type"].startsWith("multipart/related") ||
        meta.parents[0] !== "appDataFolder"
      )
        throw Error("invalid Drive upload");
      files.set(data.id, { id: data.id, name: meta.name, data });
      return r.fulfill({ json: { id: data.id } });
    }
    if (uri.searchParams.has("spaces"))
      return r.fulfill({
        json: {
          files: (reverse
            ? [...files.values()].reverse()
            : [...files.values()]
          ).map(({ id, name }) => ({ id, name })),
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
try {
  const a = await open(),
    { click, page } = a;
  wrong = true;
  await click("Google Drive に接続する");
  await page.getByText(/アカウントが違います/).waitFor();
  wrong = false;
  await click("Google Drive に接続する");
  await click("初めて使う");
  await click("予想アプリ");
  await click("予想する");
  await click("カスタマイズ予想");
  await page.locator("input:not([type])").fill("テスト");
  await page.locator("textarea").fill("同期 1");
  await click("予想を保存する");
  await expect.poll(() => files.size).toBe(1);
  const b = await open();
  await b.click("Google Drive に接続する");
  await b.click("ホームへ");
  await b.click("予想アプリ");
  await b.click("未判定の予想を見る");
  await b.click("テスト");
  await b.page.locator("textarea").fill("同期 2");
  await b.click("変更を保存する");
  await expect.poll(() => files.size).toBe(2);
  await click("予想アプリに戻る");
  await click("未判定の予想を見る");
  await click("テスト");
  await page.locator("textarea").fill("同期 3");
  await click("変更を保存する");
  await expect.poll(() => files.size).toBe(3);
  await click(/未同期/);
  await click(/競合を比較/);
  await expect(page.getByText("同期 2")).toBeVisible();
  await expect(page.getByText("同期 3")).toBeVisible();
  await click("両方残す");
  await click("別々に保存する");
  await expect.poll(() => files.size).toBe(5);
  await expect(page.getByText("すべて同期済み")).toBeVisible();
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
  await click("ログアウト");
  await click("ログアウトする");
  await expect(
    page.getByRole("button", { name: "Google でログイン" }),
  ).toBeVisible();
  if (errors.length) throw errors[0];
  console.log(
    "Production subpath, login, sync, restore, conflict resolution, logout OK",
  );
} finally {
  await browser.close();
  server.close();
  await rm(root, { recursive: true, force: true });
}
