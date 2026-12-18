// Mocked end-to-end checks for the behaviours in BUILD_NOTES.md.
// Real Chrome + the production build, against tests/e2e/mock-supabase.mjs.
// Nothing here talks to the real Supabase project.
//
//   npm run e2e:build   (once, builds against the mock)
//   npm run test:e2e

import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { attachRealtime } from "./mock-supabase.mjs";
import { BASE_URL, horizontalOverflow, newContext, startStack } from "./harness.mjs";

const PIN = "2468"; // synthetic
let stack;
let mock;

before(async () => {
  stack = await startStack();
  mock = stack.mock;
});

after(async () => {
  await stack?.stop();
});

beforeEach(() => mock.reset());

function seedActive(players = ["Aman", "Bina", "Chirag"], extra = {}) {
  return mock.seedSession({ name: "Test night", buyIn: 500, pin: PIN, players, ...extra });
}

async function open(path, { pin, realtime = "ok", width = 390, contextOptions = {} } = {}) {
  const { context, consoleErrors } = await newContext(stack.browser, { width, ...contextOptions });
  const detach = realtime ? await attachRealtime(context, mock, { mode: realtime }) : () => {};
  if (pin) {
    const [, , sessionId] = path.split("/");
    await context.addInitScript(
      ([id, value]) => {
        try {
          if (!sessionStorage.getItem("seeded")) {
            localStorage.setItem(`pokerbook_auth_${id}`, value);
            sessionStorage.setItem("seeded", "1");
          }
        } catch {
          // ignore
        }
      },
      [sessionId, pin],
    );
  }
  const page = await context.newPage();
  await page.goto(`${BASE_URL}${path}`);
  const close = async () => {
    detach();
    await context.close();
  };
  return { page, context, consoleErrors, close };
}

const card = (page, name) => page.getByRole("article", { name: new RegExp(`^${name},`) });
const selectSeat = (page, name) => card(page, name).getByRole("button", { name: /^Select / }).click();
const count = (page, name) => card(page, name).locator("span.tnum").first();
const rpcCalls = (fn) => mock.calls.filter((c) => c.fn === fn);

async function waitFor(fn, { timeout = 5000, interval = 100, message = "condition" } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`Timed out waiting for ${message}`);
}

/* ─── Player names ─────────────────────────────────────────────────────── */

describe("player names", () => {
  test("new session rejects case-insensitive duplicates inline and creates nothing", async () => {
    const { page, close } = await open("/new", { realtime: null });
    await page.getByLabel("host PIN").fill(PIN);
    await page.getByLabel("player 1 name").fill("Aman");
    await page.getByLabel("player 2 name").fill("  AMAN ");
    await page.getByRole("button", { name: "Start session" }).click();
    await page.getByText("already at the table.").waitFor();
    assert.equal(await page.getByLabel("player 2 name").getAttribute("aria-invalid"), "true");
    assert.equal(mock.db.sessions.length, 0);
    // Fixing the name lets the session start.
    await page.getByLabel("player 2 name").fill("Bina");
    await page.getByRole("button", { name: "Start session" }).click();
    await page.getByText("Your host PIN").waitFor();
    assert.equal(mock.db.sessions.length, 1);
    assert.deepEqual(mock.db.players.map((p) => p.name), ["Aman", "Bina"]);
    await close();
  });

  test("adding a player mid-game uses the same duplicate rule", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN });
    await page.getByText("editing").waitFor();
    await page.getByRole("button", { name: "Add player" }).click();
    await page.getByLabel("New player").fill("  bina ");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByText("already at the table.").waitFor();
    assert.equal(rpcCalls("add_player_with_pin").length, 0);
    await page.getByLabel("New player").fill("Dev");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await card(page, "Dev").waitFor();
    await close();
  });
});

/* ─── Session creation (atomic RPC; no direct table access) ────────────── */

describe("session creation", () => {
  const directCalls = () => mock.calls.filter((c) => c.fn.startsWith("DIRECT"));

  async function fillAndStart(page, { players = ["Aman", "Bina"] } = {}) {
    await page.getByLabel("host PIN").fill(PIN);
    await page.getByLabel("player 1 name").fill(players[0]);
    await page.getByLabel("player 2 name").fill(players[1]);
    await page.getByRole("button", { name: "Start session" }).click();
  }

  test("creates the session and roster with ONE server call and no direct table writes", async () => {
    const { page, close } = await open("/new", { realtime: null });
    await fillAndStart(page, { players: ["  Aman  Rao ", "Bina"] });
    await page.getByText("Your host PIN").waitFor();
    const creates = rpcCalls("create_session_with_players");
    assert.equal(creates.length, 1);
    assert.equal(creates[0].args.p_host_pin, PIN);
    assert.deepEqual(creates[0].args.p_players, ["Aman Rao", "Bina"]);
    assert.match(creates[0].args.p_short_code, /^[A-Za-z0-9]{8}$/);
    assert.equal(mock.db.sessions.length, 1);
    assert.deepEqual(mock.db.players.map((p) => p.name), ["Aman Rao", "Bina"]);
    assert.equal(directCalls().length, 0);
    // The PIN the host sees is the one they typed, and the session opens.
    assert.equal(await page.getByText(PIN, { exact: true }).count(), 1);
    await page.getByRole("button", { name: "Open session" }).click();
    await page.waitForURL(/\/session\//);
    await close();
  });

  test("a failed create leaves no session or players behind, keeps the form, and a retry works", async () => {
    mock.options.failCreateAfterSession = true;
    const { page, close } = await open("/new", { realtime: null });
    await fillAndStart(page);
    await page.getByText("Couldn't create the session.").waitFor();
    assert.equal(mock.db.sessions.length, 0);
    assert.equal(mock.db.players.length, 0);
    assert.equal(directCalls().length, 0, "no compensating delete or fallback inserts");
    assert.equal(await page.getByLabel("player 1 name").inputValue(), "Aman");
    assert.equal(await page.getByLabel("host PIN").inputValue(), PIN);
    mock.options.failCreateAfterSession = false;
    await page.getByRole("button", { name: "Start session" }).click();
    await page.getByText("Your host PIN").waitFor();
    assert.equal(mock.db.sessions.length, 1);
    await close();
  });

  test("a short-code collision is retried with a fresh code", async () => {
    mock.options.collideCreate = 2;
    const { page, close } = await open("/new", { realtime: null });
    await fillAndStart(page);
    await page.getByText("Your host PIN").waitFor();
    const codes = rpcCalls("create_session_with_players").map((c) => c.args.p_short_code);
    assert.equal(codes.length, 3);
    assert.equal(new Set(codes).size, 3);
    assert.equal(mock.db.sessions.length, 1);
    await close();
  });

  test("when the create RPC is not installed nothing is written and the host sees the usual message", async () => {
    mock.options.createRpc = false;
    const { page, close } = await open("/new", { realtime: null });
    await fillAndStart(page);
    await page.getByText("Couldn't create the session.").waitFor();
    assert.equal(rpcCalls("create_session_with_players").length, 1, "no retry loop");
    assert.equal(mock.db.sessions.length, 0);
    assert.equal(directCalls().length, 0);
    await close();
  });

  test("the app only ever reads explicit safe columns (the restricted mock refuses host_pin and *)", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN });
    await page.getByText("editing").waitFor();
    await card(page, "Aman").waitFor();
    assert.equal(directCalls().length, 0);
    await close();
  });
});

/* ─── Edit access ──────────────────────────────────────────────────────── */

describe("edit access", () => {
  test("correct stored PIN is verified and unlocks edit controls", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN });
    await page.getByText("editing").waitFor();
    await selectSeat(page, "Aman");
    await page.getByRole("button", { name: "Add one buy-in for Aman" }).waitFor();
    assert.ok(rpcCalls("verify_session_pin").length >= 1, "stored PIN must be verified with the server");
    await close();
  });

  test("a wrong stored PIN falls back to view-only, is cleared, and can be re-entered", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: "1357" });
    await page.getByText("Your saved PIN no longer works.").waitFor();
    assert.equal(await page.getByRole("button", { name: "Add one buy-in for Aman" }).count(), 0);
    assert.equal(await page.evaluate((id) => localStorage.getItem(`pokerbook_auth_${id}`), session.id), null);

    await page.getByRole("button", { name: "Unlock to edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Unlock to edit" });
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute("aria-modal"), "true");
    await page.getByLabel("4-digit host PIN").fill("0000");
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
    await page.getByText("That PIN didn't match.").waitFor();
    await page.getByLabel("4-digit host PIN").fill(PIN);
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
    await selectSeat(page, "Aman");
    await page.getByRole("button", { name: "Add one buy-in for Aman" }).waitFor();
    await close();
  });

  test("a non-PIN string in storage never grants edit mode", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: "true" });
    await page.getByText("View only", { exact: true }).first().waitFor();
    assert.equal(await page.getByRole("button", { name: /Add one buy-in/ }).count(), 0);
    await close();
  });

  test("view-only participants see no edit controls and a clear unlock route on every screen", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`);
    await page.getByText("Following along. Enter the host PIN to edit.").waitFor();
    assert.equal(await page.getByRole("button", { name: /buy-in for/ }).count(), 0);
    assert.equal(await page.getByRole("link", { name: "End session" }).count(), 0);

    await page.goto(`${BASE_URL}/session/${session.id}/end`);
    await page.getByRole("heading", { name: "Host PIN needed" }).waitFor();
    await page.getByRole("button", { name: "Unlock to edit" }).waitFor();
    await close();
  });

  test("if the server rejects the PIN mid-session the page drops to view-only", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN });
    await selectSeat(page, "Aman");
    await page.getByRole("button", { name: "Add one buy-in for Aman" }).waitFor();
    mock.db.sessions[0].host_pin = "9999"; // host changed the PIN elsewhere
    await page.getByRole("button", { name: "Add one buy-in for Aman" }).click();
    await page.getByText("Your host PIN no longer works.").first().waitFor();
    assert.equal(await page.getByRole("button", { name: "Add one buy-in for Aman" }).count(), 0);
    await close();
  });
});

/* ─── Buy-ins ──────────────────────────────────────────────────────────── */

describe("buy-ins", () => {
  test("rapid taps send one atomic request at a time and show pending feedback", async () => {
    const session = seedActive();
    mock.options.delayRpc.set("adjust_player_buy_in", 600);
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN });
    await selectSeat(page, "Aman");
    const plus = page.getByRole("button", { name: "Add one buy-in for Aman" });
    await plus.waitFor();
    for (let i = 0; i < 5; i++) await plus.click({ force: true, noWaitAfter: true });
    await page.getByText("Saving…", { exact: true }).waitFor();
    assert.equal(await card(page, "Aman").getAttribute("aria-busy"), "true");
    await waitFor(async () => (await count(page, "Aman").textContent()) === "2", { message: "count 2" });
    await page.waitForTimeout(800);
    assert.equal(rpcCalls("adjust_player_buy_in").length, 1);
    assert.equal(mock.db.players.find((p) => p.name === "Aman").total_buy_ins, 2);
    await close();
  });

  test("buy-ins cannot go below one", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN });
    await selectSeat(page, "Bina");
    const minus = page.getByRole("button", { name: "Subtract one buy-in from Bina" });
    await minus.waitFor();
    assert.equal(await minus.isDisabled(), true);
    await minus.click({ force: true });
    await page.waitForTimeout(300);
    assert.equal(rpcCalls("adjust_player_buy_in").length, 0);
    // The server floor holds even if a client sends -1 anyway (mirrors GREATEST(1, ...)).
    const bina = mock.db.players.find((p) => p.name === "Bina");
    const res = await fetch(`http://127.0.0.1:54321/rest/v1/rpc/adjust_player_buy_in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ player_id: bina.id, p_delta: -1, p_pin: PIN }),
    });
    assert.equal((await res.json())[0].total_buy_ins, 1);
    await close();
  });

  test("a slow refresh that started before a buy-in can't roll the count back", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN });
    await selectSeat(page, "Aman");
    await page.getByRole("button", { name: "Add one buy-in for Aman" }).waitFor();
    mock.options.readDelay = 1200;
    await page.evaluate(() => window.dispatchEvent(new Event("focus"))); // starts a slow, soon-stale read
    await page.waitForTimeout(250);
    mock.options.readDelay = 0;
    await page.getByRole("button", { name: "Add one buy-in for Aman" }).click();
    await waitFor(async () => (await count(page, "Aman").textContent()) === "2", { message: "count 2" });
    await page.waitForTimeout(1600); // the stale read lands now
    assert.equal(await count(page, "Aman").textContent(), "2");
    await close();
  });
});

/* ─── Live sync across tabs ────────────────────────────────────────────── */

describe("live sync (mocked realtime)", () => {
  test("a second device sees additions, buy-in changes and the session ending", async () => {
    const session = seedActive();
    const host = await open(`/session/${session.id}`, { pin: PIN });
    const viewer = await open(`/session/${session.id}`);
    await selectSeat(host.page, "Aman");
    await host.page.getByRole("button", { name: "Add one buy-in for Aman" }).waitFor();
    await viewer.page.getByText("View only", { exact: true }).first().waitFor();
    await viewer.page.getByText("Live", { exact: true }).waitFor();

    await host.page.getByRole("button", { name: "Add player" }).click();
    await host.page.getByLabel("New player").fill("Dev");
    await host.page.getByRole("button", { name: "Add", exact: true }).click();
    await card(viewer.page, "Dev").waitFor({ timeout: 3000 });

    await selectSeat(host.page, "Bina");
    await host.page.getByRole("button", { name: "Add one buy-in for Bina" }).click();
    await waitFor(async () => (await count(viewer.page, "Bina").textContent()) === "2", { timeout: 3000, message: "viewer sees Bina=2" });

    await selectSeat(host.page, "Chirag");
    await host.page.getByRole("button", { name: "Remove Chirag" }).click();
    await host.page.getByRole("button", { name: "Remove", exact: true }).click();
    await waitFor(async () => (await card(viewer.page, "Chirag").count()) === 0, { timeout: 3000, message: "viewer sees Chirag removed" });

    // End the session from the host's final-count screen.
    await host.page.goto(`${BASE_URL}/session/${session.id}/end`);
    const values = { Aman: "500", Bina: "1000", Dev: "500" };
    for (const [name, value] of Object.entries(values)) {
      await host.page.getByRole("article", { name }).getByLabel("final chips").fill(value);
    }
    await host.page.getByRole("button", { name: "Save & end session" }).first().click();
    await host.page.waitForURL(/\/summary$/);
    await viewer.page.waitForURL(/\/summary$/, { timeout: 4000 });
    await viewer.page.getByRole("heading", { name: "Settle up" }).waitFor();
    await host.close();
    await viewer.close();
  });

  test("without the realtime publication, Pokerbook's broadcast pings still sync edits", async () => {
    const session = seedActive();
    const host = await open(`/session/${session.id}`, { pin: PIN, realtime: "silent" });
    const viewer = await open(`/session/${session.id}`, { realtime: "silent" });
    await selectSeat(host.page, "Aman");
    await host.page.getByRole("button", { name: "Add one buy-in for Aman" }).waitFor();
    await viewer.page.getByText("Live", { exact: true }).waitFor();
    await host.page.getByRole("button", { name: "Add one buy-in for Aman" }).click();
    await waitFor(async () => (await count(viewer.page, "Aman").textContent()) === "2", { timeout: 3000, message: "broadcast sync" });
    await host.close();
    await viewer.close();
  });

  test("with realtime down, the page says so and refreshes on focus and on a timer", async () => {
    const session = seedActive();
    const viewer = await open(`/session/${session.id}`, { realtime: "error" });
    await viewer.page.getByText("auto-refreshing").waitFor({ timeout: 15000 });
    // Change made outside this browser.
    mock.db.players.find((p) => p.name === "Aman").total_buy_ins = 4;
    await viewer.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await waitFor(async () => (await count(viewer.page, "Aman").textContent()) === "4", { timeout: 3000, message: "focus refresh" });
    mock.db.players.find((p) => p.name === "Bina").total_buy_ins = 3;
    await waitFor(async () => (await count(viewer.page, "Bina").textContent()) === "3", { timeout: 12000, message: "poll refresh" });
    await viewer.close();
  });

  test("a failed refresh keeps the last numbers and says it's offline", async () => {
    const session = seedActive();
    const viewer = await open(`/session/${session.id}`);
    await card(viewer.page, "Aman").waitFor();
    mock.options.failReads = true;
    await viewer.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await viewer.page.getByText("offline · showing last update").waitFor();
    assert.equal(await count(viewer.page, "Aman").textContent(), "1");
    mock.options.failReads = false;
    await viewer.close();
  });
});

/* ─── Final count ──────────────────────────────────────────────────────── */

async function fillCounts(page, values) {
  for (const [name, value] of Object.entries(values)) {
    await page.getByRole("article", { name }).getByLabel("final chips").fill(value);
  }
}

describe("final count", () => {
  test("missing counts block saving and name who's missing", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    await fillCounts(page, { Aman: "700" });
    await page.getByText("2 chip counts left: Bina and Chirag.").waitFor();
    assert.equal(await page.getByRole("button", { name: "Save & end session" }).first().isDisabled(), true);
    await close();
  });

  // Regression: these were once stripped to digits and saved as 500, 1250, 13 and 100000000.
  test("malformed chip text stays as typed, is flagged on the field, and can't be saved", async () => {
    const session = seedActive(); // 3 x 500 = 1500 bank
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    const aman = page.getByRole("article", { name: "Aman" }).getByLabel("final chips");
    const save = page.getByRole("button", { name: "Save & end session" }).first();
    const form = page.locator("form#end-session-form");
    await fillCounts(page, { Bina: "500", Chirag: "500" });

    // A valid value first, so we can prove it doesn't stay eligible behind invalid text.
    await aman.fill("500");
    await page.getByText("✓ chip counts match the bank.").waitFor();
    assert.equal(await save.isEnabled(), true);

    const cases = [
      ["-500", "whole rupees only — digits, no signs or decimals."],
      ["12.50", "whole rupees only — digits, no signs or decimals."],
      ["1e3", "whole rupees only — digits, no signs or decimals."],
      ["1000000000", "too large — max ₹99,99,99,999."],
    ];
    for (const [raw, message] of cases) {
      await aman.fill(raw);
      assert.equal(await aman.inputValue(), raw, "kept exactly as typed");
      assert.equal(await aman.getAttribute("aria-invalid"), "true");
      const errorId = await aman.getAttribute("aria-describedby");
      assert.equal(await page.locator(`[id="${errorId}"]`).textContent(), message);
      await page.getByText("fix the final chips for Aman.").waitFor();
      assert.equal(await save.isDisabled(), true, `${raw}: save disabled`);
      assert.equal(await page.getByRole("button", { name: "review even split…" }).count(), 0, `${raw}: no even split`);
      // Force every submit path: Enter in the field and a programmatic submit.
      await aman.press("Enter");
      await form.evaluate((f) => f.requestSubmit());
      await page.waitForTimeout(300);
    }

    assert.equal(rpcCalls("finalize_session_with_pin").length, 0, "no save request for invalid text");
    assert.equal(rpcCalls("update_player_with_pin").length, 0);
    assert.match(page.url(), /\/end$/);
    assert.equal(mock.db.sessions[0].status, "active");
    assert.deepEqual(mock.db.players.map((p) => p.final_chips), [null, null, null]);

    // Correcting the text restores a valid, saveable total.
    await aman.fill("500");
    assert.equal(await aman.getAttribute("aria-invalid"), null);
    await page.getByText("✓ chip counts match the bank.").waitFor();
    await save.click();
    await page.waitForURL(/\/summary$/);
    assert.deepEqual(mock.db.players.map((p) => p.final_chips), [500, 500, 500]);
    await close();
  });

  test("a blank count is missing, and an explicit zero is a valid count", async () => {
    const session = seedActive([{ name: "Aman", buyIns: 2 }, "Bina", "Chirag"]); // 2000 bank
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    await fillCounts(page, { Aman: "1500", Chirag: "500" });
    await page.getByText("1 chip count left: Bina.").waitFor();
    await page.locator("form#end-session-form").evaluate((f) => f.requestSubmit());
    await page.getByText("needs a count (₹0 is fine).").waitFor();
    assert.equal(rpcCalls("finalize_session_with_pin").length, 0);
    await fillCounts(page, { Bina: "0" });
    await page.getByText("✓ chip counts match the bank.").waitFor();
    await page.getByRole("button", { name: "Save & end session" }).first().click();
    await page.waitForURL(/\/summary$/);
    assert.deepEqual(mock.db.players.map((p) => p.final_chips), [1500, 0, 500]);
    await close();
  });

  test("mismatch shows the gap; an even split is previewed before it's applied", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    await fillCounts(page, { Aman: "700", Bina: "500", Chirag: "100" }); // 1300 vs 1500 bank
    await page.getByText(/Short by ₹200/).waitFor();
    await page.getByRole("button", { name: "review even split…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("spread the ₹200 shortfall?").waitFor();
    // Nothing changes until the host applies it.
    assert.equal(await page.getByRole("article", { name: "Aman" }).getByLabel("final chips").inputValue(), "700");
    await dialog.getByRole("button", { name: "Apply split" }).click();
    await page.getByText("✓ chip counts match the bank.").waitFor();
    const values = await Promise.all(
      ["Aman", "Bina", "Chirag"].map((n) => page.getByRole("article", { name: n }).getByLabel("final chips").inputValue()),
    );
    assert.deepEqual(values, ["767", "567", "166"]);
    await close();
  });

  test("a split that would make a count negative is refused", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    await fillCounts(page, { Aman: "1100", Bina: "50", Chirag: "650" }); // over by 300 → -100 each
    await page.getByRole("button", { name: "review even split…" }).click();
    await page.getByRole("dialog").getByText("can't split this evenly.").waitFor();
    await page.getByRole("dialog").getByText(/Bina below ₹0/).waitFor();
    assert.equal(await page.getByRole("button", { name: "Apply split" }).count(), 0);
    await page.getByRole("button", { name: "ok, i'll recount." }).click();
    assert.equal(await page.getByRole("article", { name: "Bina" }).getByLabel("final chips").inputValue(), "50");
    await close();
  });

  test("a failed save keeps the counts, doesn't navigate, and retry finishes", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    await fillCounts(page, { Aman: "900", Bina: "300", Chirag: "300" });
    mock.options.failNth.set("finalize_session_with_pin", 1);
    await page.getByRole("button", { name: "Save & end session" }).first().click();
    await page.getByText(/Couldn't save the counts\. Nothing is final yet/).waitFor();
    assert.match(page.url(), /\/end$/);
    assert.equal(mock.db.sessions[0].status, "active");
    assert.deepEqual(mock.db.players.map((p) => p.final_chips), [null, null, null]);
    assert.equal(await page.getByRole("article", { name: "Bina" }).getByLabel("final chips").inputValue(), "300");
    mock.options.failNth.clear();

    await page.getByRole("button", { name: "Try again" }).first().click();
    await page.waitForURL(/\/summary$/);
    assert.equal(mock.db.sessions[0].status, "ended");
    assert.deepEqual(mock.db.players.map((p) => p.final_chips), [900, 300, 300]);
    await close();
  });

  test("buy-ins changed elsewhere stop the save and refresh the numbers", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN, realtime: "silent" });
    await fillCounts(page, { Aman: "900", Bina: "300", Chirag: "300" });
    const save = page.getByRole("button", { name: "Save & end session" }).first();
    await save.waitFor();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500); // let the post-subscribe refresh finish
    // Bina gets another buy-in on a different phone just as the host taps save (no ping).
    mock.options.beforeNextRead = {
      table: "players",
      run: () => (mock.db.players.find((p) => p.name === "Bina").total_buy_ins = 2),
    };
    await save.click();
    await page.getByText(/Bina's buy-ins changed on another device/).waitFor();
    assert.equal(rpcCalls("finalize_session_with_pin").length, 0);
    assert.equal(rpcCalls("update_player_with_pin").length, 0);
    assert.equal(mock.db.sessions[0].status, "active");
    await close();
  });

  // Regression: with the old per-player fallback, update_player_with_pin wrote
  // Aman's stale buy-in count (1) back over the one added on another device.
  async function raceBuyInDuringSave() {
    const session = seedActive(["Aman", "Bina"]); // one ₹500 buy-in each; bank ₹1,000
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN, realtime: "silent" });
    await fillCounts(page, { Aman: "600", Bina: "400" });
    const save = page.getByRole("button", { name: "Save & end session" }).first();
    await save.waitFor();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    // Revalidation reads pass; the other device's buy-in lands just before the save request runs.
    mock.options.beforeNextRpc = {
      fn: "finalize_session_with_pin",
      run: () => (mock.db.players.find((p) => p.name === "Aman").total_buy_ins = 2),
    };
    await save.click();
    return { page, close };
  }

  function assertBuyInKeptAndNothingFinal() {
    assert.equal(mock.db.players.find((p) => p.name === "Aman").total_buy_ins, 2, "the late buy-in is still stored");
    assert.equal(mock.db.sessions[0].status, "active");
    assert.deepEqual(mock.db.players.map((p) => p.final_chips), [null, null]);
    assert.equal(rpcCalls("update_player_with_pin").length, 0);
    assert.equal(rpcCalls("end_session_with_pin").length, 0);
  }

  test("race, atomic RPC installed: a buy-in landing during save is kept and the stale counts are refused", async () => {
    const { page, close } = await raceBuyInDuringSave();
    await page.getByText(/Aman's buy-ins changed on another device/).waitFor();
    assert.match(page.url(), /\/end$/);
    assertBuyInKeptAndNothingFinal();

    // The screen refreshes to the new buy-in; recount and save.
    const amanBuyIns = page.getByRole("group", { name: "Buy-ins for Aman" });
    await waitFor(async () => (await amanBuyIns.textContent()).includes("2"), { message: "Aman shows 2 buy-ins" });
    await fillCounts(page, { Aman: "1100" });
    await page.getByText("✓ chip counts match the bank.").waitFor();
    await page.getByRole("button", { name: "Save & end session" }).first().click();
    await page.waitForURL(/\/summary$/);
    assert.equal(mock.db.players.find((p) => p.name === "Aman").total_buy_ins, 2);
    assert.equal(mock.db.sessions[0].status, "ended");
    await close();
  });

  test("race, atomic RPC missing: nothing is saved, the buy-in is kept and the counts stay", async () => {
    mock.options.finalizeRpc = false;
    const { page, close } = await raceBuyInDuringSave();
    await page.getByText(/can't save final counts safely right now/).waitFor();
    assert.match(page.url(), /\/end$/);
    assertBuyInKeptAndNothingFinal();
    assert.equal(await page.getByRole("article", { name: "Aman" }).getByLabel("final chips").inputValue(), "600");
    await close();
  });

  test("without the atomic RPC every save is refused with the counts kept", async () => {
    mock.options.finalizeRpc = false;
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    await fillCounts(page, { Aman: "900", Bina: "300", Chirag: "300" });
    await page.getByRole("button", { name: "Save & end session" }).first().click();
    await page.getByText(/can't save final counts safely right now/).waitFor();
    await page.getByText("Can't save safely yet. Your counts are kept.").waitFor();
    assert.equal(rpcCalls("finalize_session_with_pin").length, 1);
    assert.equal(rpcCalls("update_player_with_pin").length, 0);
    assert.equal(rpcCalls("end_session_with_pin").length, 0);
    assert.equal(mock.db.sessions[0].status, "active");
    assert.match(page.url(), /\/end$/);
    await close();
  });

  test("saves through the atomic finalise RPC only", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    await fillCounts(page, { Aman: "900", Bina: "300", Chirag: "300" });
    await page.getByRole("button", { name: "Save & end session" }).first().click();
    await page.waitForURL(/\/summary$/);
    assert.equal(rpcCalls("finalize_session_with_pin").length, 1);
    assert.equal(rpcCalls("update_player_with_pin").length, 0);
    await close();
  });

  test("editing an ended session keeps its end time", async () => {
    const endedAt = "2026-10-10T18:45:00.000Z";
    const session = seedActive(
      [
        { name: "Aman", finalChips: 600 },
        { name: "Bina", finalChips: 400 },
      ],
      { status: "ended", endedAt },
    );
    const { page, close } = await open(`/session/${session.id}/end`, { pin: PIN });
    await fillCounts(page, { Aman: "700", Bina: "300" });
    await page.getByRole("button", { name: "Save changes" }).first().click();
    await page.waitForURL(/\/summary$/);
    assert.equal(mock.db.sessions[0].ended_at, endedAt);
    assert.equal(rpcCalls("end_session_with_pin").length, 0);
    await close();
  });
});

/* ─── Summary ──────────────────────────────────────────────────────────── */

function seedEnded(players) {
  return mock.seedSession({ name: "Done night", buyIn: 500, pin: PIN, status: "ended", endedAt: "2026-10-10T18:45:00.000Z", players });
}

describe("summary", () => {
  test("balanced table: payments come first on phones and conserve every balance", async () => {
    const session = seedEnded([
      { name: "Aman", buyIns: 2, finalChips: 1600 },
      { name: "Bina", buyIns: 1, finalChips: 0 },
      { name: "Aman", buyIns: 1, finalChips: 400 }, // same name, different player
    ]);
    const { page, close } = await open(`/session/${session.id}/summary`);
    const settle = page.getByRole("region", { name: "Settle up" });
    await settle.waitFor();
    const settleTop = (await settle.boundingBox()).y;
    const standingTop = (await page.getByRole("region", { name: "Standings" }).boundingBox()).y;
    assert.ok(settleTop < standingTop, "settle up should be above the standing on phones");
    await settle.getByText("2 payments").waitFor();
    await close();
  });

  test("desktop keeps the two-column layout with the standing on the left", async () => {
    const session = seedEnded([
      { name: "Aman", buyIns: 1, finalChips: 800 },
      { name: "Bina", buyIns: 1, finalChips: 200 },
    ]);
    const { page, close } = await open(`/session/${session.id}/summary`, { width: 1440 });
    const settle = await page.getByRole("region", { name: "Settle up" }).boundingBox();
    const standing = await page.getByRole("region", { name: "Standings" }).boundingBox();
    assert.ok(standing.x < settle.x, "standing on the left");
    assert.ok(Math.abs(standing.y - settle.y) < 40, "columns share a row");
    assert.ok(standing.width > settle.width, "standing column is wider");
    await close();
  });

  test("all-even table says no payments are needed", async () => {
    const session = seedEnded([
      { name: "Aman", finalChips: 500 },
      { name: "Bina", finalChips: 500 },
    ]);
    const { page, close } = await open(`/session/${session.id}/summary`);
    await page.getByText("everyone's even.").waitFor();
    await page.getByText("No payments needed.").waitFor();
    await close();
  });

  test("unbalanced or incomplete tables put settle-up on hold with the reason", async () => {
    const short = seedEnded([
      { name: "Aman", finalChips: 600 },
      { name: "Bina", finalChips: 300 },
    ]);
    let ctx = await open(`/session/${short.id}/summary`);
    await ctx.page.getByText("settle-up is on hold.").waitFor();
    await ctx.page.getByText(/short the table bank \(₹1,000\) by ₹100/).waitFor();
    await ctx.page.getByText("Ask the host to fix the counts.").waitFor();
    assert.equal(await ctx.page.getByRole("button", { name: "Share settlements" }).count(), 0);
    await ctx.close();

    const missing = seedEnded([{ name: "Aman", finalChips: 1000 }, { name: "Bina" }]);
    ctx = await open(`/session/${missing.id}/summary`, { pin: PIN });
    await ctx.page.getByText("No final count for Bina.").waitFor();
    await ctx.page.getByRole("link", { name: "Fix the counts" }).waitFor();
    await ctx.close();
  });
});

/* ─── Copy & share ─────────────────────────────────────────────────────── */

const breakClipboard = () => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: () => Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" })) },
  });
  document.execCommand = () => false;
};

describe("copy and share", () => {
  test("invite link copy failure shows a selectable link", async () => {
    const session = seedActive();
    const { page, context, close } = await open(`/session/${session.id}`);
    await context.addInitScript(breakClipboard);
    await page.reload();
    await page.getByRole("button", { name: "Copy invite link" }).click();
    const field = page.getByLabel("invite link", { exact: true });
    await field.waitFor();
    assert.match(await field.inputValue(), /\/session\/|\/s\//);
    await close();
  });

  test("cancelling the native share sheet is silent", async () => {
    const session = seedEnded([
      { name: "Aman", finalChips: 700 },
      { name: "Bina", finalChips: 300 },
    ]);
    const { page, context, close } = await open(`/session/${session.id}/summary`);
    await context.addInitScript(() => {
      navigator.share = () => Promise.reject(Object.assign(new Error("cancel"), { name: "AbortError" }));
    });
    await page.reload();
    await page.getByRole("button", { name: "Share settlements" }).click();
    await page.waitForTimeout(400);
    assert.equal(await page.getByLabel("settlements").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Share settlements" }).count(), 1);
    await close();
  });

  test("share and clipboard failure shows the summary text to copy by hand", async () => {
    const session = seedEnded([
      { name: "Aman", finalChips: 700 },
      { name: "Bina", finalChips: 300 },
    ]);
    const { page, context, close } = await open(`/session/${session.id}/summary`);
    await context.addInitScript(() => {
      navigator.share = () => Promise.reject(Object.assign(new Error("nope"), { name: "NotAllowedError" }));
    });
    await context.addInitScript(breakClipboard);
    await page.reload();
    await page.getByRole("button", { name: "Share settlements" }).click();
    const field = page.getByLabel("settlements");
    await field.waitFor();
    assert.match(await field.inputValue(), /bina pays aman ₹200/);
    await close();
  });

  test("successful copy says so", async () => {
    const session = seedEnded([
      { name: "Aman", finalChips: 700 },
      { name: "Bina", finalChips: 300 },
    ]);
    const { page, context, close } = await open(`/session/${session.id}/summary`);
    await context.addInitScript(() => {
      delete Navigator.prototype.share;
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.resolve() } });
    });
    await page.reload();
    await page.getByRole("button", { name: "Share settlements" }).click();
    await page.getByRole("button", { name: "copied — paste it in the group." }).waitFor();
    await close();
  });
});

describe("full game flow", () => {
  test("mobile host goes from game setup to a balanced settlement", async () => {
    const { page, consoleErrors, close } = await open("/", { width: 390 });
    const capture = async (name) => {
      if (process.env.POKERBOOK_FLOW_CAPTURE_DIR) {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `${process.env.POKERBOOK_FLOW_CAPTURE_DIR}/${name}.png`, fullPage: true });
      }
    };
    await page.getByRole("link", { name: "Start a game" }).click();
    await page.getByLabel("player 1 name").fill("Ari");
    await page.getByLabel("player 2 name").fill("Bea");
    await page.getByRole("button", { name: "₹100", exact: true }).click();
    await page.getByLabel("host PIN").fill(PIN);
    await page.getByText("₹200 starting bank").waitFor();
    assert.equal(await horizontalOverflow(page), 0);
    // No PIN is captured in the screenshot: the setup field remains masked.
    await capture("01-setup");
    await page.getByRole("button", { name: "Start session" }).click();
    await page.getByRole("button", { name: "Open session" }).click();
    await selectSeat(page, "Ari");
    await page.getByRole("button", { name: "Add one buy-in for Ari" }).click();
    await page.getByRole("group", { name: "Table bank" }).getByText("₹300").waitFor();
    await capture("02-table");
    await page.getByRole("link", { name: "End session" }).click();
    await page.getByRole("article", { name: "Ari" }).getByLabel("final chips").fill("260");
    await page.getByRole("article", { name: "Bea" }).getByLabel("final chips").fill("40");
    await page.getByRole("button", { name: "Save & end session" }).first().waitFor();
    assert.equal(await horizontalOverflow(page), 0);
    await capture("03-count");
    await page.getByRole("button", { name: "Save & end session" }).first().click();
    await page.waitForURL(/\/summary$/);
    const payments = page.getByRole("region", { name: "Settle up" });
    await payments.getByText("Bea pays", { exact: true }).waitFor();
    await payments.getByText("₹60", { exact: true }).waitFor();
    assert.equal(await horizontalOverflow(page), 0);
    assert.deepEqual(consoleErrors, []);
    assert.equal(rpcCalls("adjust_player_buy_in").length, 1);
    await capture("04-settle");
    await close();
  });

  test("the phone walkthrough reaches settlement without writing any games", async () => {
    const { page, close } = await open("/session/flow-preview", { realtime: null, width: 320 });
    await page.getByRole("button", { name: "Start sample game" }).click();
    await selectSeat(page, "Ari");
    await page.getByRole("button", { name: "Add one buy-in for Ari" }).click();
    await page.getByRole("group", { name: "Table bank" }).getByText("₹400").waitFor();
    await page.getByRole("button", { name: "End session" }).click();
    assert.equal(await page.getByRole("button", { name: "See settlements" }).isDisabled(), true);
    await page.getByRole("button", { name: "Use sample counts" }).click();
    await page.getByRole("button", { name: "See settlements" }).click();
    await page.getByRole("region", { name: "Payments" }).getByText("₹60", { exact: true }).waitFor();
    assert.equal(await horizontalOverflow(page), 0);
    assert.equal(mock.calls.length, 0);
    await close();
  });
});

/* ─── Accessibility & layout ───────────────────────────────────────────── */

describe("accessibility and layout", () => {
  test("delete dialog traps focus, closes on Escape and returns focus", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN });
    await selectSeat(page, "Bina");
    const remove = page.getByRole("button", { name: "Remove Bina" });
    await remove.click();
    const dialog = page.getByRole("dialog", { name: "Remove Bina?" });
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute("aria-modal"), "true");
    for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
    assert.equal(await dialog.evaluate((el) => el.contains(document.activeElement)), true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await remove.evaluate((el) => el === document.activeElement), true);
    await close();
  });

  test("the sample table selects the right seat without sending any game RPCs", async () => {
    const { page, close } = await open("/session/table-preview", { realtime: null });
    const bank = page.getByLabel("Table bank").locator("strong");
    await bank.getByText("₹600").waitFor();
    assert.equal(await page.getByRole("button", { name: /Add one buy-in/ }).count(), 0);
    await selectSeat(page, "Bea");
    await page.getByRole("button", { name: "Add one buy-in for Bea" }).click();
    await bank.getByText("₹700").waitFor();
    assert.equal(await count(page, "Bea").textContent(), "2");
    assert.equal(await count(page, "Cam").textContent(), "1");
    await page.getByRole("button", { name: "Subtract one buy-in from Bea" }).click();
    await bank.getByText("₹600").waitFor();
    assert.equal(mock.calls.length, 0);
    await close();
  });

  test("seven-player sessions switch to the scoreboard without losing controls", async () => {
    const session = seedActive(["Aman", "Bina", "Cam", "Dev", "Eli", "Fia", "Gia"]);
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN, width: 320 });
    await page.locator(".floorRoster").waitFor();
    await selectSeat(page, "Gia");
    await page.getByRole("button", { name: "Add one buy-in for Gia" }).click();
    await waitFor(async () => (await count(page, "Gia").textContent()) === "2");
    assert.equal(await count(page, "Aman").textContent(), "1");
    assert.equal(await horizontalOverflow(page), 0);
    await close();
  });

  test("primary touch targets are at least 44px on a phone", async () => {
    const session = seedActive();
    const { page, close } = await open(`/session/${session.id}`, { pin: PIN, width: 320 });
    await selectSeat(page, "Aman");
    await page.getByRole("button", { name: "Add one buy-in for Aman" }).waitFor();
    await page.waitForTimeout(1200); // let entrance animations settle
    const names = ["Add one buy-in for Aman", "Subtract one buy-in from Aman", "Remove Aman", "Copy invite link"];
    for (const name of names) {
      const box = await page.getByRole("button", { name }).boundingBox();
      assert.ok(box.height >= 44 && box.width >= 44, `${name}: ${box.width}x${box.height}`);
    }
    await close();
  });

  test("no sideways scrolling and no console errors at 320px with reduced motion", async () => {
    const active = seedActive(["Aman", "Shreyaskumar Venkataramanan-Iyer", "Bina"]);
    const ended = seedEnded([
      { name: "Shreyaskumar Venkataramanan-Iyer", buyIns: 3, finalChips: 100000 },
      { name: "Bina", buyIns: 1, finalChips: 0 },
    ]);
    // Make the bank large so stats show 6-digit amounts.
    mock.db.sessions[1].buy_in_amount = 25000;
    for (const path of ["/", "/new", `/session/${active.id}`, `/session/${active.id}/end`, `/session/${ended.id}/summary`]) {
      const { page, consoleErrors, close } = await open(path, {
        pin: PIN,
        width: 320,
        contextOptions: { reducedMotion: "reduce" },
      });
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(500);
      assert.equal(await horizontalOverflow(page), 0, `${path} overflows`);
      assert.deepEqual(consoleErrors, [], `${path} console errors`);
      await close();
    }
  });
});
