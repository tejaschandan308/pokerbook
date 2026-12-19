// Run against a built preview with POKERBOOK_TEST_URL and NEXT_PUBLIC_SUPABASE_URL.
// All non-preview traffic is intercepted. No hosted profile is read or written.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { findBrowser } from "./harness.mjs";

test("creating a profile at #login opens History without navigating", async () => {
  const origin = new URL(process.env.POKERBOOK_TEST_URL).origin;
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  try {
    const context = await browser.newContext({
      viewport: { width: 360, height: 800 },
      storageState: {
        cookies: [],
        origins: [
          {
            origin,
            localStorage: [
              {
                name: "sb-" + backend.hostname.split(".")[0] + "-auth-token",
                value: JSON.stringify({
                  access_token: "fixture",
                  refresh_token: "fixture",
                  expires_at: Math.floor(Date.now() / 1000) + 3600,
                  user: { id: "fixture" },
                }),
              },
            ],
          },
        ],
      },
    });
    let linked = false;
    const tableId = "00000000-0000-0000-0000-000000000001";
    let profile;
    let writes = 0;
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== backend.origin) return route.abort();
      if (url.pathname === "/rest/v1/pb_profiles") {
        if (request.method() === "PATCH") {
          profile = { ...profile, ...request.postDataJSON() };
          return route.fulfill({ json: profile });
        }
        if (request.method() === "POST") {
          writes++;
          profile = request.postDataJSON();
          return route.fulfill({ status: 201, body: "" });
        }
        return route.fulfill({ json: profile ? [profile] : [] });
      }
      if (url.pathname === "/rest/v1/sessions")
        return route.fulfill({
          json: [
            {
              name: "Friday game",
              id: tableId,
              status: "active",
              buy_in_amount: 500,
              short_code: "Game1234",
            },
          ],
        });
      if (url.pathname === "/rest/v1/players")
        return route.fulfill({ json: [{ name: "@test_player", id: "seat", total_buy_ins: 1 }] });
      if (url.pathname === "/rest/v1/rpc/session_has_pin") return route.fulfill({ json: true });
      if (url.pathname === "/rest/v1/rpc/pb_join_table") {
        linked = request.postDataJSON().p_session_id === tableId;
        return route.fulfill({ json: { state: "linked", handle: "test_player", seat: "seat" } });
      }
      if (url.pathname === "/rest/v1/pb_games") {
        if (linked)
          return route.fulfill({
            json: [
              {
                session_id: tableId,
                sessions: { name: "Friday game", status: "active", buy_in_amount: 500, ended_at: null },
                players: { name: "@test_player", total_buy_ins: 1, final_chips: null },
              },
            ],
          });
        return route.fulfill({
          json: [850, 200, 900, 300, 600].map((final_chips, i) => ({
            session_id: "test-" + i,
            sessions: {
              name: ["Friday at Aman’s", "Saturday night", "Weekend game", "Sunday poker", "Home game"][
                i
              ],
              status: "ended",
              buy_in_amount: 500,
              ended_at: new Date(2026, 10 - i, 16).toISOString(),
            },
            players: { name: "Sam", total_buy_ins: 1, final_chips },
          })),
        });
      }
      if (url.pathname === "/rest/v1/pb_requests")
        return route.fulfill({
          json: [
            { sender: "test_player", recipient: "avery_long_handle_20" },
            { sender: "avery_long_handle_20", recipient: "test_player" },
            { sender: "bina", recipient: "test_player" },
          ],
        });
      if (url.pathname === "/rest/v1/rpc/pb_board")
        return route.fulfill({
          json: [
            { handle: "test_player", games: 5, wins: 3 },
            { handle: "avery_long_handle_20", games: 4, wins: 2 },
          ],
        });
      return route.fulfill({ json: [] });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(origin + "/account#login");
    await page.getByPlaceholder("Your handle").fill("test_player");
    await page.getByRole("button", { name: "Create profile" }).click();
    await page.getByRole("heading", { name: "Game history" }).waitFor();
    assert.equal(writes, 1);
    assert.equal(await page.getByText("Saving…").count(), 0);
    await page.locator(".memberTop").getByText("@test_player").waitFor();
    async function checkLayout(screen) {
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 850 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        if (process.env.POKERBOOK_SCREENSHOTS) {
          await page.screenshot({
            path: `docs/qa/screenshots/player-profiles/${screen}-${width}.png`,
            fullPage: true,
          });
        }
      }
    }
    await page.getByText("5 games · 3 wins · 60% win rate").waitFor();
    await page.getByRole("img", { name: /Cumulative net/ }).waitFor();
    await page.getByText("14.0%", { exact: true }).waitFor();
    await page.getByRole("button", { name: /Oct 2026/ }).click();
    assert.equal(await page.locator(".savedGame").count(), 1);
    await page.getByRole("button", { name: "Show all games" }).click();
    assert.equal(await page.locator(".savedGame").count(), 5);
    await page.getByRole("button", { name: "Edit profile" }).click();
    await page.getByLabel("Display name").fill("Sam Lee");
    const picture = await page.locator(".seatIcon").first().screenshot();
    await page
      .getByLabel("Choose photo")
      .setInputFiles({ name: "profile.png", mimeType: "image/png", buffer: picture });
    await page.getByRole("button", { name: "Remove photo" }).waitFor();
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByText("Profile saved.").waitFor();
    assert.match(profile.avatar, /^data:image\/jpeg;base64,\/9j\//);
    await page.reload();
    await page.getByText("Sam Lee", { exact: true }).waitFor();
    await page.locator(".memberTop .portrait").waitFor();
    await checkLayout("history");
    await page.getByRole("button", { name: "Edit profile" }).click();
    await page.getByRole("button", { name: "Remove photo" }).click();
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByText("Profile saved.").waitFor();
    assert.equal(profile.avatar, null);
    await page.getByRole("button", { name: "Friends", exact: true }).click();
    await page.getByPlaceholder("Friend’s handle").waitFor();
    await checkLayout("friends");
    await page.getByRole("button", { name: "Leaderboard" }).click();
    await page.getByRole("heading", { name: "Friends leaderboard" }).waitFor();
    await checkLayout("leaderboard");
    await page.goto(origin + "/new");
    await page.getByRole("button", { name: "Seat me as @test_player" }).click();
    assert.equal(await page.getByLabel("player 1 name").inputValue(), "@test_player");
    await page.goto(origin + "/");
    await page.getByLabel("Session code").fill("Game1234");
    await page.getByRole("button", { name: "Join Table →" }).click();
    await page.getByText(/Results save automatically/).waitFor();
    assert.equal(linked, true);
    await page.goto(origin + "/account");
    await page.getByText("In progress").waitFor();
    await page.getByRole("heading", { name: "Your first game is underway" }).waitFor();
    assert.equal(await page.locator(".keyFigures").count(), 0);
    await context.clearCookies();
    const guest = await browser.newPage();
    await guest.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.fulfill({ json: {} }),
    );
    await guest.goto(origin + "/account");
    await guest.getByPlaceholder("Email address").waitFor({ timeout: 5000 });
    if (process.env.POKERBOOK_SCREENSHOTS)
      await guest.screenshot({ path: "docs/qa/screenshots/player-profiles/sign-in-1280.png", fullPage: true });
  } finally {
    await browser.close();
  }
});
