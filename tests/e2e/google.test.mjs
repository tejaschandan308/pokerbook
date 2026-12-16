import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { findBrowser } from "./harness.mjs";

test("Google sign-in preserves club and table destinations", async () => {
  const origin = new URL(process.env.POKERBOOK_TEST_URL).origin;
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  try {
    const context = await browser.newContext({
      viewport: { width: 360, height: 800 },
    });
    let enabled = false;
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== backend.origin) return route.abort();
      if (url.pathname === "/auth/v1/settings")
        return route.fulfill({ json: { external: { google: enabled } } });
      return route.fulfill({ body: "Simulated authorization" });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const button = page.getByRole("button", { name: "Continue with Google" });
    await page.goto(origin + "/account", { waitUntil: "networkidle" });
    assert.equal(await button.count(), 0);
    await page.getByRole("button", { name: "Email me a link" }).waitFor();
    enabled = true;
    for (const search of ["?next=clubs", "?join=00000000-0000-0000-0000-000000000001"]) {
      await page.goto(origin + "/account" + search + "#login");
      await button.click();
      await page.waitForURL(backend.origin + "/auth/v1/authorize**");
      const params = new URL(page.url()).searchParams;
      assert.equal(params.get("provider"), "google");
      assert.equal(params.get("redirect_to"), origin + "/account" + search);
    }
  } finally {
    await browser.close();
  }
});
