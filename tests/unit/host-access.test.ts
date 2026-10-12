import { test } from "node:test";
import assert from "node:assert/strict";
import { isInvalidPinError, resolveHostAccess } from "../../src/lib/host-access.ts";

const SESSION_PIN = "2468"; // synthetic

function server({ hasPin = true, failHasPin = false, failVerify = false } = {}) {
  const verified: string[] = [];
  return {
    verified,
    checkHasPin: async () => {
      if (failHasPin) throw new Error("offline");
      return hasPin;
    },
    verifyPin: async (pin: string) => {
      verified.push(pin);
      if (failVerify) throw new Error("offline");
      return pin === SESSION_PIN;
    },
  };
}

test("correct stored PIN is verified with the server before granting edit mode", async () => {
  const s = server();
  const { access, clearStoredPin } = await resolveHostAccess({ ...s, storedPin: SESSION_PIN });
  assert.deepEqual(access, { mode: "host", pin: SESSION_PIN });
  assert.equal(clearStoredPin, false);
  assert.equal(s.verified.length, 1);
});

test("any other stored string does not grant edit mode and is cleared", async () => {
  for (const stored of ["1357", "true", "abcd", "246", "24689"]) {
    const { access, clearStoredPin } = await resolveHostAccess({ ...server(), storedPin: stored });
    assert.deepEqual(access, { mode: "viewer", reason: "invalid-pin" }, stored);
    assert.equal(clearStoredPin, true);
  }
});

test("participants without a stored PIN are view-only", async () => {
  const { access } = await resolveHostAccess({ ...server(), storedPin: null });
  assert.deepEqual(access, { mode: "viewer", reason: "no-pin" });
});

test("a failed PIN check stays view-only, keeps the PIN, and can be retried", async () => {
  const { access, clearStoredPin } = await resolveHostAccess({ ...server({ failVerify: true }), storedPin: SESSION_PIN });
  assert.deepEqual(access, { mode: "viewer", reason: "check-failed" });
  assert.equal(clearStoredPin, false);
});

test("if we can't tell whether the session has a PIN, we don't assume edit access", async () => {
  const { access } = await resolveHostAccess({ ...server({ failHasPin: true }), storedPin: null });
  assert.deepEqual(access, { mode: "viewer", reason: "check-failed" });
});

test("legacy sessions without a host PIN stay editable", async () => {
  const { access } = await resolveHostAccess({ ...server({ hasPin: false }), storedPin: null });
  assert.deepEqual(access, { mode: "host", pin: null });
});

test("invalid pin errors from RPCs are recognised", () => {
  assert.equal(isInvalidPinError({ message: "invalid pin" }), true);
  assert.equal(isInvalidPinError({ message: "network down" }), false);
  assert.equal(isInvalidPinError(null), false);
});
