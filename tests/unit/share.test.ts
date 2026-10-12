import { test } from "node:test";
import assert from "node:assert/strict";
import { copyText, shareOrCopy } from "../../src/lib/share.ts";

const abort = () => Object.assign(new Error("cancelled"), { name: "AbortError" });
const denied = () => Object.assign(new Error("denied"), { name: "NotAllowedError" });

test("native share success", async () => {
  const outcome = await shareOrCopy({ text: "x" }, { navigator: { share: async () => {} } });
  assert.equal(outcome, "shared");
});

test("cancelling the share sheet is not an error and does not copy", async () => {
  let copied = false;
  const outcome = await shareOrCopy(
    { text: "x" },
    {
      navigator: {
        share: async () => { throw abort(); },
        clipboard: { writeText: async () => { copied = true; } },
      },
    },
  );
  assert.equal(outcome, "cancelled");
  assert.equal(copied, false);
});

test("share failure falls back to clipboard", async () => {
  let copied = "";
  const outcome = await shareOrCopy(
    { text: "settle up" },
    {
      navigator: {
        share: async () => { throw denied(); },
        clipboard: { writeText: async (t) => { copied = t; } },
      },
    },
  );
  assert.equal(outcome, "copied");
  assert.equal(copied, "settle up");
});

test("clipboard failure tries the legacy copy", async () => {
  const outcome = await copyText("link", {
    navigator: { clipboard: { writeText: async () => { throw denied(); } } },
    legacyCopy: () => true,
  });
  assert.equal(outcome, "copied");
});

test("share and every copy path failing reports failure so the UI can show a manual fallback", async () => {
  const outcome = await shareOrCopy(
    { text: "x" },
    {
      navigator: {
        share: async () => { throw denied(); },
        clipboard: { writeText: async () => { throw denied(); } },
      },
      legacyCopy: () => false,
    },
  );
  assert.equal(outcome, "failed");
});

test("no clipboard API at all reports failure", async () => {
  assert.equal(await copyText("x", { navigator: {}, legacyCopy: () => false }), "failed");
});

test("preferShare=false copies even when share exists", async () => {
  let shared = false;
  const outcome = await shareOrCopy(
    { text: "x", preferShare: false },
    { navigator: { share: async () => { shared = true; }, clipboard: { writeText: async () => {} } } },
  );
  assert.equal(outcome, "copied");
  assert.equal(shared, false);
});
