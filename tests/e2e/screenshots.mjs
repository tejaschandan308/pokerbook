// Captures key screens at 320, 390, 768 and 1440px against synthetic data.
// Usage: node tests/e2e/screenshots.mjs <label> [--all]
//   <label>  folder name under docs/qa/screenshots (e.g. before, after)
//   --all    also capture Home and New session
// Requires `npm run e2e:build` first.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BASE_URL, horizontalOverflow, newContext, startStack } from "./harness.mjs";
import { attachRealtime } from "./mock-supabase.mjs";

const label = process.argv[2] || "after";
const includeAll = process.argv.includes("--all");
const outDir = join("docs", "qa", "screenshots", label);
mkdirSync(outDir, { recursive: true });

const WIDTHS = [320, 390, 768, 1440];
const PIN = "2468"; // synthetic test PIN

const stack = await startStack();
const { mock, browser } = stack;
const report = [];

const roster = [
  { name: "Aman", buyIns: 3 },
  { name: "Bina", buyIns: 1 },
  { name: "Chirag", buyIns: 2 },
  { name: "Dev", buyIns: 1 },
  { name: "Shreyaskumar Venkataraman", buyIns: 4 },
  { name: "Farah", buyIns: 2 },
];
// Sums to 13 buy-ins x 500 = 6500.
const balancedChips = [2600, 0, 1400, 900, 1100, 500];

function seedActive() {
  return mock.seedSession({ name: "Friday at Aman's", buyIn: 500, pin: PIN, shortCode: "Fr1dAy26", players: roster });
}

function seedEnded() {
  return mock.seedSession({
    name: "Friday at Aman's",
    buyIn: 500,
    pin: PIN,
    status: "ended",
    endedAt: "2026-10-10T18:45:00.000Z",
    players: roster.map((p, i) => ({ ...p, finalChips: balancedChips[i] })),
  });
}

async function capture(name, width, url, { host = true, prepare, sessionId, height } = {}) {
  const { context, consoleErrors } = await newContext(browser, {
    width,
    height: height ?? (width < 768 ? 800 : 900),
    deviceScaleFactor: width < 768 ? 2 : 1,
    hostPins: host && sessionId ? { [sessionId]: PIN } : {},
  });
  const detach = await attachRealtime(context, mock);
  const page = await context.newPage();
  await page.goto(`${BASE_URL}${url}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  if (prepare) await prepare(page);
  await page.waitForTimeout(500);
  const overflow = await horizontalOverflow(page);
  const file = join(outDir, `${name}-${width}.png`);
  await page.screenshot({ path: file, fullPage: true });
  report.push({ file, overflow, consoleErrors: [...consoleErrors] });
  detach();
  await context.close();
}

async function fillChips(page, values) {
  const inputs = page.locator('input[id^="final-chips-"]');
  const count = await inputs.count();
  for (let i = 0; i < count && i < values.length; i++) {
    await inputs.nth(i).fill(String(values[i]));
  }
  await page.locator("body").click({ position: { x: 2, y: 2 } });
}

for (const width of WIDTHS) {
  if (includeAll) {
    await capture("home", width, "/", { host: false });
    await capture("new-session", width, "/new", { host: false });
  }

  const active = seedActive();
  await capture("active-host", width, `/session/${active.id}`, { sessionId: active.id });
  if (width <= 390) {
    await capture("active-viewer", width, `/session/${active.id}`, { host: false, sessionId: active.id });
  }

  // Final count with a ₹200 shortfall so the mismatch bar is visible.
  const counting = seedActive();
  const shortChips = [...balancedChips];
  shortChips[0] -= 200;
  await capture("final-count-mismatch", width, `/session/${counting.id}/end`, {
    sessionId: counting.id,
    prepare: (page) => fillChips(page, shortChips),
  });

  const ended = seedEnded();
  await capture("summary", width, `/session/${ended.id}/summary`, { sessionId: ended.id });
}

// Extra states at phone width: correction preview, save failure, settle-up on hold.
if (label !== "before") {
  const preview = seedActive();
  const previewChips = [...balancedChips];
  previewChips[0] -= 200;
  await capture("final-count-split-preview", 390, `/session/${preview.id}/end`, {
    sessionId: preview.id,
    height: 844,
    prepare: async (page) => {
      await fillChips(page, previewChips);
      await page.getByRole("button", { name: "review even split…" }).click();
      await page.getByRole("dialog").waitFor();
    },
  });

  const failing = seedActive();
  await capture("final-count-save-failed", 390, `/session/${failing.id}/end`, {
    sessionId: failing.id,
    prepare: async (page) => {
      await fillChips(page, balancedChips);
      mock.options.failRpc.set("finalize_session_with_pin", 1);
      await page.getByRole("button", { name: "save & end session." }).first().click();
      await page.getByText(/Couldn't save the counts/).waitFor();
      mock.options.failRpc.clear();
    },
  });

  const invalid = seedActive();
  const invalidChips = balancedChips.map(String);
  invalidChips[0] = "-500";
  invalidChips[2] = "12.50";
  await capture("final-count-invalid", 390, `/session/${invalid.id}/end`, {
    sessionId: invalid.id,
    prepare: (page) => fillChips(page, invalidChips),
  });

  // A database without the pending finalize_session_with_pin migration.
  const unavailable = seedActive();
  await capture("final-count-rpc-missing", 390, `/session/${unavailable.id}/end`, {
    sessionId: unavailable.id,
    prepare: async (page) => {
      await fillChips(page, balancedChips);
      mock.options.finalizeRpc = false;
      await page.getByRole("button", { name: "save & end session." }).first().click();
      await page.getByText(/can't save final counts safely/).waitFor();
      mock.options.finalizeRpc = true;
    },
  });

  const onHold = mock.seedSession({
    name: "Friday at Aman's",
    buyIn: 500,
    pin: PIN,
    status: "ended",
    endedAt: "2026-10-10T18:45:00.000Z",
    players: roster.map((p, i) => ({ ...p, finalChips: i === 0 ? balancedChips[0] - 200 : balancedChips[i] })),
  });
  await capture("summary-on-hold-viewer", 390, `/session/${onHold.id}/summary`, { host: false, sessionId: onHold.id });
}

await stack.stop();

let problems = 0;
for (const r of report) {
  const issues = [];
  if (r.overflow > 0) issues.push(`horizontal overflow ${r.overflow}px`);
  if (r.consoleErrors.length) issues.push(`console: ${r.consoleErrors.join(" | ")}`);
  if (issues.length) problems++;
  console.log(`${issues.length ? "!!" : "ok"} ${r.file}${issues.length ? " — " + issues.join("; ") : ""}`);
}
console.log(`\n${report.length} screenshots, ${problems} with issues.`);
