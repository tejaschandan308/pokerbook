import { chromium } from "playwright-core";
import { findBrowser } from "./harness.mjs";
import test from "node:test";
import assert from "node:assert/strict";
test("Game room resumes linked tables and quick buy-ins target the selected seat", async () => {
  const browser = await chromium.launch({ executablePath: findBrowser() });
  const origin = process.env.POKERBOOK_TEST_URL;
  const id = "00000000-0000-4000-8000-000000000001";
  const game = {
    id,
    name: "Friday Night Regulars",
    short_code: "Friday88",
    created_at: new Date().toISOString(),
    status: "active",
    buy_in_amount: 500,
  };
  const roster = ["Daniel", "Priya", "Alex", "Jay", "Sarah", "Aman", "Marcus", "Rohit"].map(
    (name, i) => ({
      id: String(i + 1),
      session_id: id,
      name,
      total_buy_ins: 1 + (i % 3),
      final_chips: null,
      created_at: game.created_at,
    }),
  );
  try {
    await Promise.all(
      [360, 1366].map(async (width) => {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          deviceScaleFactor: width > 900 ? 0.7 : 1,
        });
        await page.route("**/*", async (route) => {
          const u = new URL(route.request().url());
          if (u.origin === origin) return route.continue();
          const t = u.pathname.split("/").pop();
          if (t === "adjust_player_buy_in") {
            const a = route.request().postDataJSON();
            if (a.player_id !== "2" || a.p_delta !== 1) throw Error("wrong player");
            return route.fulfill({ json: { ...roster[1], total_buy_ins: 3 } });
          }
          return route.fulfill({
            json:
              t === "sessions"
                ? [game]
                : t === "players"
                  ? roster
                  : t === "settings"
                    ? { external: { google: true } }
                    : t === "session_has_pin"
                      ? false
                      : [],
          });
        });
        await page.goto(origin + "/session/" + id);
        await page.locator(".seatCard").first().waitFor({ timeout: 8000 });
        if (width === 1366) {
          await page.getByRole("button", { name: "Select seat Priya" }).click({ timeout: 5000 });
          await page.locator(".quickSeat button").click({ timeout: 5000 });
          await page.locator(".quickSeat").getByText("₹1,500").waitFor({ timeout: 5000 });
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        await page.evaluate(
          ({ k }) =>
            localStorage.setItem(
              k,
              JSON.stringify({
                access_token: "fixture",
                refresh_token: "fixture",
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user: { id: "fixture" },
              }),
            ),
          {
            k:
              "sb-" +
              new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname.split(".")[0] +
              "-auth-token",
          },
        );
        await page.route("**/rest/v1/pb_games*", (r) =>
          r.fulfill({
            json: [
              game,
              {
                ...game,
                id: "2",
                name: "Riverside",
                status: "ended",
                ended_at: new Date().toISOString(),
              },
            ].map((g) => ({
              session_id: g.id,
              sessions: g,
              players: { total_buy_ins: 1, final_chips: 750 },
            })),
          }),
        );
        await page.goto(origin + "/");
        await page.getByText("Resume →").waitFor({ timeout: 4000 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        await page.getByText("Resume →").click();
        await page.waitForURL(origin + "/session/" + id);
        await page.close();
      }),
    );
  } finally {
    await browser.close();
  }
});
