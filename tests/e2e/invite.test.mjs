import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { findBrowser } from "./harness.mjs";

test("WhatsApp invite, Google return, profile creation and club membership", async () => {
  const origin = new URL(process.env.POKERBOOK_TEST_URL).origin;
  const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const browser = await chromium.launch({ executablePath: findBrowser() });
  try {
    const context = await browser.newContext({
      viewport: { width: 360, height: 800 },
    });
    const token = "00000000-0000-4000-8000-000000000001";
    const club = { id: "fixture", name: "River & Co", host: "sam", owner: "sam", accepted: true };
    let joined = false,
      profile = false,
      link = null;
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    await context.addInitScript(
      ({ origin, key }) => {
        if (location.origin === origin && location.pathname === "/account")
          localStorage.setItem(
            key,
            JSON.stringify({
              access_token: "fixture",
              refresh_token: "fixture",
              expires_at: Date.now() / 1000 + 3600,
              user: { id: "fixture" },
            }),
          );
      },
      { origin, key: "sb-" + backend.hostname.split(".")[0] + "-auth-token" },
    );
    await context.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== backend.origin) return route.abort();
      const send = (json) => route.fulfill({ json });
      switch (url.pathname.split("/").pop()) {
        case "authorize":
          return route.fulfill({ body: "OAuth" });
        case "pb_profiles":
          if (req.method() === "POST") {
            profile = true;
            return route.fulfill({ status: 201, body: "" });
          }
          return send(profile ? [{ handle: "sam" }] : []);
        case "pb_clubs_home":
          return send(profile ? { handle: "sam", clubs: joined ? [club] : [], friends: [] } : null);
        case "pb_club_details":
          return send({
            members: [{ handle: "sam", wins: 0, games: 0 }],
            series: [],
            pending: [],
            games: [],
          });
        case "pb_invite_link": {
          const { p_action, p_token } = req.postDataJSON();
          if (["preview", "join"].includes(p_action)) {
            assert.equal(p_token, token);
            if (p_action === "join") joined = true;
            return send(club);
          }
          if (p_action === "create") link = { token, expires: "2099-01-01T00:00:00Z" };
          if (p_action === "revoke") link = null;
          return route.fulfill({ body: JSON.stringify(link), contentType: "application/json" });
        }
        default:
          return send([]);
      }
    });
    const click = (name) => page.getByRole("button", { name, exact: true }).click();
    const invite = origin + "/invite#" + token;
    await page.goto(invite);
    await click("Continue with Google");
    await page.waitForURL(backend.origin + "/auth/v1/authorize**");
    const redirect = new URL(page.url()).searchParams.get("redirect_to");
    assert.equal(redirect, origin + "/account?next=invite");
    assert.ok(!page.url().includes(token));
    await page.goto(redirect);
    await page.getByPlaceholder("Your handle").fill("sam");
    await click("Create profile");
    await page.getByText("River & Co", { exact: true }).waitFor();
    assert.equal(joined, false);
    await click("Join club");
    await click("Members");
    assert.ok(joined);
    await click("Create invite link");
    const share = page.getByRole("link", { name: /Share on WhatsApp/ });
    const wa = new URL(await share.getAttribute("href"));
    assert.equal(wa.host, "wa.me");
    assert.ok(wa.searchParams.get("text").endsWith(invite));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    page.once("dialog", (d) => d.accept());
    await click("Revoke link");
    await page.getByText("Invite link revoked.").waitFor();
    await page.goto(invite);
    await page.waitForURL(origin + "/clubs?club=fixture");
  } finally {
    await browser.close();
  }
});
