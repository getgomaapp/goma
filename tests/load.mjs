import { EncryptedStore } from "../src/vault-sync.ts";
import { empty } from "../src/model.ts";
// Local, synthetic Drive only. No personal accounts or data are used.
import { chromium, expect } from "@playwright/test";
import { Vault, newKey, importKey } from "../src/encryption.ts";
import { labels } from "../src/model.ts";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { build, preview } from "vite";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, cpus } from "node:os";
import { join } from "node:path";

const n = 10000,
  pending = Number(process.env.PENDING ?? 5000),
  ms = Number(process.env.DELAY_MS ?? 0);
assert(
  Number.isInteger(pending) &&
    pending >= 1 &&
    pending <= n &&
    ms >= 0 &&
    ms <= 200,
);
const root = await mkdtemp(join(tmpdir(), "goma-load-"));
process.env.VITE_GOOGLE_CLIENT_ID = "mock.apps.googleusercontent.com";
const files = new Map(),
  meta = [],
  now = Date.now(),
  account = "load-test",
  device = crypto.randomUUID();
function file(name, data) {
  const id = crypto.randomUUID(),
    raw = JSON.stringify(data);
  files.set(id, raw);
  meta.push({
    id,
    name,
    version: "1",
    size: String(Buffer.byteLength(raw)),
    createdTime: new Date(now).toISOString(),
  });
  return id;
}
const key = await newKey(),
  vault = new Vault(account);
vault.keys.set(key.keyId, await importKey(key.keyId, key));
for (let i = 0; i < 2; i++)
  file("goma.predictions.key.v2." + key.keyId + ".json", key);
for (let i = 0; i < n; i++) {
  const id = crypto.randomUUID(),
    at = now - (n - i) * 60000;
  const value = {
    type: "answer",
    kind: "カスタマイズ",
    question:
      "負荷検証 No." + String(i + 1).padStart(5, "0") + " 今年の読書目標は？",
    text:
      "年内に" +
      ((i % 70) + 1) +
      "冊を読み、印象に残った場面をノートに書き留める。",
    created: at - 86400000,
    due: i < pending ? now + 86400000 : at,
  };
  if (i >= pending)
    value.review = {
      result: labels[i % 3],
      at,
      note: "週末を利用して読み進めた。来年は別のジャンルにも挑戦したい。",
    };
  file(
    "goma.predictions.v2." + id + ".json",
    await vault.seal(id, {
      device,
      schemaVersion: 1,
      appId: "predictions",
      id,
      record: crypto.randomUUID(),
      parents: [],
      at,
      value,
    }),
  );
}
// Prepare an existing account via the real sync engine. LEGACY=1 starts with
// the exact previous fixture (only original files) and times snapshot creation too.
const legacy = !!process.env.LEGACY;
if (!legacy) {
  const remote = {
    list: async () => meta.slice(),
    get: async (id) => JSON.parse(files.get(id)),
    create: async (name, data) => file(name, data),
    clock: async () => now,
  };
  const source = new EncryptedStore(account, remote);
  await source.sync(await source.unlock(undefined));
  assert.equal(meta.filter((f) => f.name.includes(".snapshot.")).length, 20);
}
const result = {
  legacy,
  n,
  pending,
  ms,
  cpu: cpus()[0].model,
  bytes: meta.reduce((s, f) => s + Number(f.size), 0),
  samples: {},
};
// To isolate post-login latency without a second slow cold run.
let latency = ms;
const errors = [];
let server,
  browser,
  calls = { list: 0, get: 0, post: 0, changes: 0 };
function sample(label, t) {
  (result.samples[label] ??= []).push(Math.round(t));
  console.log(label, Math.round(t), "ms");
}
try {
  await build({ logLevel: "silent", build: { outDir: root } });
  execFileSync("node", ["sw-build.mjs", root]);
  server = await preview({
    build: { outDir: root },
    preview: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: "chrome" });
  result.chrome = browser.version();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (r) => {
    const req = r.request(),
      u = new URL(req.url());
    if (req.url().startsWith(url)) return r.continue();
    if (u.hostname === "accounts.google.com")
      return r.fulfill({
        contentType: "application/javascript",
        body: 'window.google={accounts:{oauth2:{initTokenClient:c=>({requestAccessToken(){c.callback({access_token:"mock",expires_in:3600,scope:c.scope})}})}}}',
      });
    if (u.hostname === "openidconnect.googleapis.com")
      return r.fulfill({
        json: {
          sub: account,
          email_verified: true,
          email: "load@example.invalid",
        },
      });
    if (
      u.hostname !== "www.googleapis.com" ||
      req.headers().authorization !== "Bearer mock"
    ) {
      errors.push("blocked request");
      return r.abort();
    }
    if (latency) await delay(latency);
    if (u.pathname === "/drive/v3/changes/startPageToken") {
      calls.changes++;
      return r.fulfill({ json: { startPageToken: String(meta.length) } });
    }
    if (u.pathname === "/drive/v3/changes") {
      calls.changes++;
      assert.equal(u.searchParams.get("spaces"), "appDataFolder");
      const from = Number(u.searchParams.get("pageToken"));
      return r.fulfill({
        json: {
          changes: meta.slice(from).map((file) => ({ fileId: file.id, file })),
          newStartPageToken: String(meta.length),
        },
      });
    }
    if (req.method() === "POST") {
      calls.post++;
      const parts = req.postDataBuffer().toString().split("\r\n");
      return r.fulfill({
        json: { id: file(JSON.parse(parts[3]).name, JSON.parse(parts[7])) },
      });
    }
    assert.equal(req.method(), "GET");
    if (u.searchParams.has("spaces")) {
      calls.list++;
      const start = Number(u.searchParams.get("pageToken")),
        end = start + Number(u.searchParams.get("pageSize"));
      return r.fulfill({
        json: {
          files: meta.slice(start, end),
          nextPageToken: end < meta.length ? String(end) : undefined,
        },
      });
    }
    calls.get++;
    if (calls.get % 2000 === 0) console.log("GET", calls.get);
    const body = files.get(u.pathname.split("/").pop());
    assert.ok(body);
    return r.fulfill({ contentType: "application/json", body });
  });
  await page.goto(url);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const paint = () =>
    page.evaluate(
      () =>
        new Promise((ok) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => ok(performance.now())),
          ),
        ),
    );
  const start = () => page.evaluate(() => performance.now());
  const connect = async (label) => {
    await button("Google でログイン").click();
    const b = button("Google Drive に接続する");
    await b.waitFor();
    calls = { list: 0, get: 0, post: 0, changes: 0 };
    const t = await start();
    await b.click();
    await button("ホームへ")
      .or(page.getByRole("alert"))
      .waitFor({ timeout: 600000 });
    sample(label, (await paint()) - t);
    console.log(label, calls);
    result[label] = calls;
    await expect(page.locator("h2")).toContainText("10000件");
    await button("ホームへ").click();
  };
  await connect("cold");
  if (!legacy)
    assert.ok(result.cold.get < 100, "Unexpected individual downloads");
  else
    assert.equal(meta.filter((f) => f.name.includes(".snapshot.")).length, 20);
  result.bytesAfterConnect = meta.reduce((size, f) => size + Number(f.size), 0);

  if (!process.env.COLD_ONLY) {
    latency = Number(process.env.SYNC_DELAY_MS ?? ms);
    assert(latency >= 0 && latency <= 200);
    result.syncDelay = latency;
    const slowdown = Number(process.env.CPU_RATE ?? 1);
    result.uiCpuRate = slowdown;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: slowdown });
    // Measure in the renderer, excluding Playwright selector and actionability overhead.
    const action = async (label, target, input) => {
      const { duration, count } = await page.evaluate(
        async ({ target, input }) => {
          const el =
            input !== undefined
              ? document.querySelector("input[type=search]")
              : target.startsWith(".")
                ? document.querySelector(target)
                : Array.from(document.querySelectorAll("button")).find(
                    (b) => b.textContent.trim() === target,
                  );
          if (!el)
            throw Error(
              "Missing " +
                target +
                " " +
                document.querySelector("h1")?.textContent,
            );
          const t = performance.now();
          if (input !== undefined) {
            Object.getOwnPropertyDescriptor(
              HTMLInputElement.prototype,
              "value",
            ).set.call(el, input);
            el.dispatchEvent(new Event("input", { bubbles: true }));
          } else el.click();
          await new Promise((ok) =>
            requestAnimationFrame(() => requestAnimationFrame(ok)),
          );
          return {
            duration: performance.now() - t,
            count: document.querySelectorAll(".card").length,
          };
        },
        { target, input },
      );
      if (label) sample(label, duration);
      return count;
    };
    await action("dashboard", ".tile");
    assert.equal(
      await page.locator(".dashboard strong").first().innerText(),
      "10000",
    );
    const back = () => action(null, ".square");
    for (let i = 0; i < 5; i++) {
      if (pending < n) {
        const shown = Math.min(20, n - pending);
        assert.equal(
          await action("historyOpen", "過去の答え合わせを見る"),
          shown,
        );
        assert.equal(await action("historySearch", null, "No.10000"), 1);
        assert.equal(await action("historyReset", null, ""), shown);
        await action("filterOpen", "絞り込み");
        await action("filterResult", "おしい");
        const apply = await page
          .getByRole("button", { name: /件の結果を見る/ })
          .innerText();
        await action("filterApply", apply.trim());
        assert.match(await page.locator("main").innerText(), /条件を解除/);
        await back();
      }
      assert.equal(
        await action("pendingOpen", "未判定の予想を見る"),
        Math.min(20, pending),
      );
      if (!i) result.domNodes = await page.locator("*").count();
      assert.equal(
        await action("pendingBroad", null, "読書"),
        Math.min(20, pending),
      );
      assert.equal(await action("pendingSearch", null, "No.00001"), 1);
      assert.equal(
        await action("pendingReset", null, ""),
        Math.min(20, pending),
      );
      if (!i && pending > 20) {
        assert.equal(await action("more", "さらに表示"), Math.min(40, pending));
        assert.equal(
          await action(
            "outsidePage",
            null,
            "No." + String(pending).padStart(5, "0"),
          ),
          1,
        );
        await expect(page.locator(".card")).toContainText(
          "No." + String(pending).padStart(5, "0"),
        );
      }
      await action("pendingBack", ".square");
    }
    // Also account for the actual local encrypted write and subsequent sync.
    await action(null, "未判定の予想を見る");
    await action(null, null, "No.00001");
    await action("editOpen", ".card");
    await page.locator("textarea").fill("編集後のテスト回答");
    calls = { list: 0, get: 0, post: 0, changes: 0 };
    const saveStart = await start();
    await button("変更を保存する").click();
    await page
      .locator(".excerpt")
      .filter({ hasText: "編集後のテスト回答" })
      .waitFor();
    sample("saveLocal", (await paint()) - saveStart);
    await back();
    await button("同期済み").waitFor({ timeout: 120000 });
    sample("saveSynced", (await paint()) - saveStart);
    assert.equal(calls.post, 1);
    result.write = calls;
    const updated = meta.at(-1);
    assert.equal(
      (
        await vault.open(
          updated.name.split(".")[3],
          JSON.parse(files.get(updated.id)),
        )
      ).value.text,
      "編集後のテスト回答",
    );
    await action(null, ".badge");
    calls = { list: 0, get: 0, post: 0, changes: 0 };
    const t = await start();
    await action(null, "同期状態を再確認");
    await page
      .getByRole("heading", { name: "すべて同期済み" })
      .waitFor({ timeout: 120000 });
    sample("syncUnchanged", (await paint()) - t);
    result.warm = calls;
    assert.equal(result.warm.list, 0);
    assert.equal(result.warm.changes, 1);
    assert.equal(result.write.list, 0);
    await expect(page.locator("main")).toContainText(/未送信 0件\s*競合 0件/);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    latency = ms;
    if (!process.env.NO_RELOAD) {
      await page.reload();
      await connect("reload");
      await action(null, ".tile");
      await action(null, "未判定の予想を見る");
      await action(null, null, "編集後のテスト回答");
      await expect(page.locator(".card")).toHaveCount(1);
    }
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(result));
  await mkdir("test-results", { recursive: true });
  await writeFile(
    "test-results/after-" +
      (legacy ? "legacy-" : "snapshot-") +
      pending +
      "-" +
      ms +
      "-" +
      (result.syncDelay ?? "cold") +
      "-" +
      (result.uiCpuRate ?? 1) +
      ".json",
    JSON.stringify(result, null, 2),
  );
} finally {
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
