import { chromium, expect } from "@playwright/test";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => {
    console.log(e);
    errors.push(e);
  });
  const click = async (text) =>
    page.getByRole("button", { name: text }).first().click();
  const shot = (name) =>
    page.screenshot({ path: "/tmp/goma-" + name + ".png", fullPage: true });
  await page.goto("http://localhost:5173");
  await click("ローカルで動作確認");
  await click("Google Drive に接続する");
  await click("初めて使う");
  await page.getByRole("button", { name: /予想アプリ/ }).waitFor();
  await shot("home");
  await click("予想アプリ");
  await shot("dashboard");
  await click("予想する");
  await click("年末のプリセット100問を見る");
  const questions = page.getByRole("listitem");
  await expect(questions).toHaveCount(100);
  await expect(questions.first()).toHaveText(
    "今年、読み終える本は全部で何冊？",
  );
  await click("予想の選択に戻る");
  await click("年末答え合わせを予想");
  await click("スキップ");
  await page.getByText(/Q. 002/).waitFor();
  await page.locator("textarea").fill("あ".repeat(900));
  await click("保存して次へ");
  await page.getByText(/Q. 003/).waitFor();
  await click("中断する");
  await expect(page.getByText("2 / 100")).toBeVisible();
  await click("予想アプリに戻る");
  await click("予想する");
  await click("カスタマイズ予想グループを編集");
  const groupName = page.getByLabel("グループ名");
  const date = page.getByLabel("答え合わせ日時");
  await groupName.fill("削除確認用");
  await click("グループを作成");
  await click("削除確認用");
  page.once("dialog", (dialog) => dialog.accept());
  await click("グループを削除");
  await expect(page.getByText("削除確認用")).toHaveCount(0);
  await groupName.fill("予備");
  await click("グループを作成");
  await expect(groupName).toHaveValue("");
  await groupName.fill("天気");
  await date.fill("2099-12-31T20:00");
  await click("グループを作成");
  await expect(page.getByText("天気", { exact: true })).toBeVisible();
  await click("予想の選択に戻る");
  await click("カスタマイズ予想");
  await page.getByLabel("グループ").selectOption({ label: "天気" });
  await expect(page.locator("input[type=datetime-local]")).toHaveCount(0);
  await page.getByLabel("お題").fill("明日の天気");
  await page.locator("textarea").fill("雪");
  await click("予想を保存して新しい予想をする");
  await expect(page.getByLabel("お題")).toHaveValue("");
  await expect(page.locator("textarea")).toHaveValue("");
  await expect(page.locator("option:checked")).toHaveText("天気");
  await click("戻る");
  await click("カスタマイズ予想グループを編集");
  await click("天気");
  await expect(
    page.getByRole("button", { name: "グループを削除" }),
  ).toBeDisabled();
  await groupName.fill("週間天気");
  await date.fill("2025-12-31T20:00");
  await click("変更を保存する");
  await expect(groupName).toHaveValue("");
  await click("予想の選択に戻る");
  await click("カスタマイズ予想");
  await expect(page.locator("option:checked")).toHaveText("週間天気");
  await page.getByLabel("グループ").selectOption({ label: "予備" });
  await page.locator("input:not([type])").fill("今日は晴れ？");
  await page.locator("textarea").fill("快晴");

  await click("予想を保存する");
  await click("予想アプリに戻る");
  await click("答え合わせをする");
  await click("おしい");
  await page.locator("textarea").fill("曇り");
  await click("判定を保存する");
  await click("過去の答え合わせを見る");
  await click("絞り込み");
  await click("おしい");
  await click("期間を指定");
  await click("解除");
  await click("1件の結果を見る");
  await click("明日の天気");
  await expect(page.getByText("曇り")).toBeVisible();
  await click("この予想を削除");
  await click("削除する");
  await click("一覧に戻る");
  await expect(page.getByText("まだ答え合わせがありません。")).toBeVisible();
  if (errors.length) throw errors[0];
  console.log("UI OK");
} finally {
  await browser.close();
}
