import { test } from "node:test";
import assert from "node:assert/strict";
import { findNameProblem, normalizePlayerName, validatePlayerNames } from "../../src/lib/player-names.ts";

test("roster duplicates are trimmed, whitespace-collapsed and case-insensitive", () => {
  const { problems, isValid } = validatePlayerNames(["Aman", " aman ", "Bina", "AMAN", "bina  "]);
  assert.equal(isValid, false);
  assert.deepEqual(problems, [null, "duplicate", null, "duplicate", "duplicate"]);
});

test("blank names are flagged per row", () => {
  const { problems } = validatePlayerNames(["Aman", "   ", ""]);
  assert.deepEqual(problems, [null, "blank", "blank"]);
});

test("distinct names pass and are normalised", () => {
  const result = validatePlayerNames(["  Aman  Kumar ", "Bina"]);
  assert.equal(result.isValid, true);
  assert.deepEqual(result.normalized, ["Aman Kumar", "Bina"]);
});

test("adding a player later uses the same rules", () => {
  const table = ["Aman", "Bina Rao"];
  assert.equal(findNameProblem("aman", table), "duplicate");
  assert.equal(findNameProblem("  BINA   rao ", table), "duplicate");
  assert.equal(findNameProblem("   ", table), "blank");
  assert.equal(findNameProblem("Chirag", table), null);
});

test("normalizePlayerName keeps the person's casing", () => {
  assert.equal(normalizePlayerName("  DeV  "), "DeV");
});
