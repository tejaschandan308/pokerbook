// Run after npm run e2e:build. Uses only the local Supabase fixture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_URL, MOCK_ENV, horizontalOverflow, newContext, startStack } from "./harness.mjs";

test("account, club, practice and invite screens use the Table shell at phone and desktop widths", async () => {
  const stack = await startStack();
  try {
    const { context, consoleErrors } = await newContext(stack.browser, { width: 320, reducedMotion: "reduce" });
    await context.route(MOCK_ENV.NEXT_PUBLIC_SUPABASE_URL + "/auth/v1/settings", async route => {
      await route.fulfill({ json: { external: { google: true } } });
    });
    const page = await context.newPage();
    const routes = [
      ["/account", "Sign in"],
      ["/clubs", "Poker clubs"],
      ["/practice", "Who wins this hand?"],
      ["/invite#00000000-0000-4000-8000-000000000001", "Join a poker club"],
      ["/s/NoGame12", /Table unavailable/],
      ["/not-a-real-page", "Page not found"],
    ];
    for (const [path, title] of routes) {
      await page.goto(BASE_URL + path);
      await page.getByRole("heading", { name: title, exact: true }).first().waitFor();
      assert.equal(await page.locator("main").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(11, 14, 23)", path);
      assert.equal(await page.locator(".loungeNav").evaluate(el => getComputedStyle(el).position), "static", path);
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        assert.equal(await horizontalOverflow(page), 0, path + " at " + width);
      }
      await page.setViewportSize({ width: 320, height: 844 });
      if (process.env.POKERBOOK_THEME_CAPTURE_DIR && ["/account", "/clubs", "/practice"].includes(path)) {
        await page.screenshot({ path: process.env.POKERBOOK_THEME_CAPTURE_DIR + path + ".png", fullPage: true, scale: "css" });
      }
    }
    await page.getByRole("navigation").getByRole("link", { name: "Practice", exact: true }).click();
    await page.getByRole("button", { name: "Split pot", exact: true }).click();
    await page.getByText("Correct · Split pot").waitFor();
    await page.getByRole("button", { name: "Next hand →" }).click();
    await page.getByText("2 / 4", { exact: true }).waitFor();
    assert.deepEqual(consoleErrors.filter(e => e.startsWith("[pageerror]")), []);
    await context.close();
  } finally {
    await stack.stop();
  }
});
