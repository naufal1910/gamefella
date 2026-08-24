import { expect, test } from "@playwright/test";
import { browserSnapshot } from "../../app/browser-fixtures";

const roomId = "00000000-0000-4000-8000-000000000001";
const hostId = "00000000-0000-4000-8000-000000000002";

const mutation = (fixture: string) => ({
  ok: true,
  kind: "snapshot",
  replayed: false,
  roomId,
  actorPlayerId: hostId,
  snapshot: browserSnapshot(fixture),
});

const assertUsableLayout = async (page: import("@playwright/test").Page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  for (const control of await page
    .locator("main button:visible, main input:visible")
    .all()) {
    const box = await control.boundingBox();
    expect(
      box?.height ?? 0,
      await control.evaluate((element) => element.outerHTML),
    ).toBeGreaterThanOrEqual(44);
  }
};

const states = [
  ["lobby", "Ruang tunggu"],
  ["selection", "Pilih huruf ronde"],
  ["answering", "Ronde 1 untuk menjawab"],
  ["reveal", "Buka jawaban"],
  ["round", "Hasil ronde"],
  ["final", "Hasil akhir"],
] as const;

test("all room states remain usable at 360px with escaped hostile content", async ({
  page,
}) => {
  const externalRequests: string[] = [];
  page.on("request", (request) => {
    if (!request.url().startsWith("http://127.0.0.1:3107"))
      externalRequests.push(request.url());
  });
  for (const [fixture, heading] of states) {
    await page.goto(`/?fixture=${fixture}`);
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await assertUsableLayout(page);
  }
  await expect(
    page.getByText('<img src=x onerror="alert(1)"> **Nama**').first(),
  ).toBeVisible();
  expect(await page.locator("img").count()).toBe(0);
  expect(externalRequests).toEqual([]);
});

test("public launcher create flow reaches every authoritative state", async ({
  page,
}) => {
  const responses: Record<string, string> = {
    create: "lobby",
    start: "selection",
    accept: "answering",
    draft: "answering",
    submit: "answering",
    reveal: "reveal",
    "reveal-next": "round",
    next: "final",
  };
  await page.route("**/api/room/**", async (route) => {
    const command =
      new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const fixture = responses[command];
    await route.fulfill({
      status: fixture === undefined ? 404 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        fixture === undefined ? { ok: false } : mutation(fixture),
      ),
    });
  });
  await page.goto("/?fixture=browser-flow");
  await expect(
    page.getByRole("heading", { name: "ABC 5 Dasar" }),
  ).toBeVisible();
  await assertUsableLayout(page);
  await page.getByRole("button", { name: "Buat ruang" }).click();
  await page.getByLabel("Nama tampilan").fill("Pengelola");
  await page.getByLabel("Jumlah ronde").fill("1");
  await page.getByRole("button", { name: "Buat ruang", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Ruang tunggu" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Mulai permainan" }).click();
  await expect(
    page.getByRole("heading", { name: "Pilih huruf ronde" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Terima huruf kandidat/ }).click();
  await expect(
    page.getByRole("heading", { name: /untuk menjawab/ }),
  ).toBeVisible();
  await page.getByLabel("Nama").fill("Andi");
  await page.getByRole("button", { name: "Kirim jawaban final" }).click();
  await page.getByRole("button", { name: "Buka jawaban ronde" }).click();
  await page.getByRole("button", { name: "Konfirmasi dan buka" }).click();
  await expect(
    page.getByRole("heading", { name: /Buka jawaban/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Lanjutkan pembukaan" }).click();
  await expect(
    page.getByRole("heading", { name: /Hasil ronde/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Mulai ronde berikutnya" }).click();
  await expect(
    page.getByRole("heading", { name: "Hasil akhir" }),
  ).toBeVisible();
});

test("public launcher join flow submits localized controls", async ({
  page,
}) => {
  await page.route("**/api/room/join", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mutation("lobby")),
    });
  });
  await page.goto("/?fixture=browser-flow");
  await page.getByRole("button", { name: "Gabung ke ruang" }).click();
  await page.getByLabel("Kode ruang").fill("ABC123");
  await page.getByLabel("Nama tampilan").fill("Pemain Dua");
  await page
    .getByRole("button", { name: "Gabung ke ruang", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Ruang tunggu" }),
  ).toBeVisible();
});

test("modal traps keyboard focus, dismisses, and restores its trigger", async ({
  page,
}) => {
  await page.goto("/?fixture=answering");
  const trigger = page.getByRole("button", { name: "Buka jawaban ronde" });
  await trigger.focus();
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: "Konfirmasi pembukaan jawaban",
  });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("button", { name: "Batal" })).toBeFocused();
  const backgroundSubmit = page.getByRole("button", {
    name: "Kirim jawaban final",
  });
  await backgroundSubmit.evaluate((element) => {
    element.addEventListener("click", () => {
      document.body.dataset.backgroundActivated = "true";
    });
  });
  await backgroundSubmit.click({ force: true });
  await expect(dialog).toBeVisible();
  expect(
    await page.evaluate(() => document.body.dataset.backgroundActivated),
  ).toBeUndefined();
  await page.getByLabel("Nama").click({ force: true });
  await expect(page.getByRole("button", { name: "Batal" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    page.getByRole("button", { name: "Konfirmasi dan buka" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Batal" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("reconnect text and reduced-motion behavior are observable", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?fixture=reconnecting");
  await expect(page.getByText(/Menghubungkan kembali/)).toBeVisible();
  const duration = await page
    .getByRole("button", { name: "Buka jawaban ronde" })
    .evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(Number.parseFloat(duration)).toBeLessThanOrEqual(0.00001);
  await page.goto("/?fixture=loading");
  await expect(page.getByText("Memulai sesi…")).toBeVisible();
  await expect(page.getByText(/Membuat atau memulihkan/)).toBeVisible();
});
