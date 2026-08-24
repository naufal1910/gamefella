import { expect, test } from "@playwright/test";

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
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    for (const control of await page
      .locator("button:visible, input:visible")
      .all()) {
      const box = await control.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  }
  await expect(
    page.getByText('<img src=x onerror="alert(1)"> **Nama**').first(),
  ).toBeVisible();
  expect(await page.locator("img").count()).toBe(0);
  expect(externalRequests).toEqual([]);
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
  expect(duration).toBe("0.00001s");
  await page.goto("/?fixture=loading");
  await expect(page.getByText("Memulai sesi…")).toBeVisible();
  await expect(page.getByText(/Membuat atau memulihkan/)).toBeVisible();
});
