// Shared plumbing for the mocked E2E checks and screenshot capture.
// The app must be built against the mock first: `npm run e2e:build`.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { createMockSupabase } from "./mock-supabase.mjs";

export const MOCK_PORT = 54321;
export const APP_PORT = Number(process.env.POKERBOOK_E2E_PORT || 3100);
export const BASE_URL = `http://127.0.0.1:${APP_PORT}`;
export const MOCK_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "mock-anon-key-not-a-secret",
};

const BROWSER_CANDIDATES = [
  process.env.POKERBOOK_CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);

export function findBrowser() {
  const found = BROWSER_CANDIDATES.find((p) => existsSync(p));
  if (!found) {
    throw new Error("No Chrome/Edge found. Set POKERBOOK_CHROME to a Chromium-based browser executable.");
  }
  return found;
}

async function waitForUrl(url, timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

export async function startStack() {
  const mock = createMockSupabase();
  await mock.listen(MOCK_PORT);

  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(APP_PORT), "-H", "127.0.0.1"], {
    env: { ...process.env, ...MOCK_ENV },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let appLog = "";
  app.stdout.on("data", (d) => (appLog += d));
  app.stderr.on("data", (d) => (appLog += d));
  await waitForUrl(BASE_URL);

  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });

  return {
    mock,
    browser,
    appLog: () => appLog,
    async stop() {
      await browser.close().catch(() => {});
      app.kill();
      await mock.close();
    },
  };
}

/** New browser context that tracks console errors and page errors. */
export async function newContext(browser, { width = 390, height = 844, reducedMotion = "no-preference", hostPins = {}, ...rest } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    reducedMotion,
    ...rest,
  });
  if (Object.keys(hostPins).length > 0) {
    await context.addInitScript((pins) => {
      for (const [sessionId, pin] of Object.entries(pins)) {
        try {
          if (!sessionStorage.getItem(`seeded_${sessionId}`)) {
            localStorage.setItem(`pokerbook_auth_${sessionId}`, pin);
            sessionStorage.setItem(`seeded_${sessionId}`, "1");
          }
        } catch {
          // storage blocked
        }
      }
    }, hostPins);
  }
  const consoleErrors = [];
  context.on("page", (page) => trackPage(page, consoleErrors));
  return { context, consoleErrors };
}

function trackPage(page, sink) {
  page.on("console", (msg) => {
    if (msg.type() === "error") sink.push(`[console] ${msg.text()}`);
  });
  page.on("pageerror", (err) => sink.push(`[pageerror] ${err.message}`));
}

/** Width of content that overflows the viewport horizontally (0 = none). */
export async function horizontalOverflow(page) {
  return page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
}
