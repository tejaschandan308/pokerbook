import { test } from "node:test";
import assert from "node:assert/strict";
import { createSession, SESSION_CODE_ATTEMPTS, type CreateSessionRpc } from "../../src/lib/create-session.ts";

const input = { name: "  Friday  ", buyInAmount: 500, pin: "1234", players: ["Aman", "Bina"] };

function fakeRpc(responses: Array<Awaited<ReturnType<CreateSessionRpc>>>) {
  const calls: Array<Parameters<CreateSessionRpc>[0]> = [];
  const rpc: CreateSessionRpc = async (args) => {
    calls.push(args);
    return responses[Math.min(calls.length - 1, responses.length - 1)];
  };
  return { rpc, calls };
}

function codes() {
  let n = 0;
  return () => `CODE000${++n}`;
}

test("makes exactly one server call carrying the whole session and roster", async () => {
  const { rpc, calls } = fakeRpc([{ data: { id: "s-1", short_code: "CODE0001" }, error: null }]);
  const result = await createSession(input, rpc, codes());
  assert.deepEqual(result, { ok: true, id: "s-1" });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    p_name: "Friday",
    p_buy_in_amount: 500,
    p_host_pin: "1234",
    p_short_code: "CODE0001",
    p_players: ["Aman", "Bina"],
  });
});

test("accepts the array form of a single-row response", async () => {
  const { rpc } = fakeRpc([{ data: [{ id: "s-2", short_code: "CODE0001" }], error: null }]);
  assert.deepEqual(await createSession(input, rpc, codes()), { ok: true, id: "s-2" });
});

test("a blank session name is sent as null", async () => {
  const { rpc, calls } = fakeRpc([{ data: { id: "s-3" }, error: null }]);
  await createSession({ ...input, name: "   " }, rpc, codes());
  assert.equal(calls[0].p_name, null);
});

test("a short-code collision retries with a fresh code and then succeeds", async () => {
  const { rpc, calls } = fakeRpc([
    { data: null, error: { code: "23505" } },
    { data: null, error: { code: "23505" } },
    { data: { id: "s-4" }, error: null },
  ]);
  assert.deepEqual(await createSession(input, rpc, codes()), { ok: true, id: "s-4" });
  assert.deepEqual(calls.map((c) => c.p_short_code), ["CODE0001", "CODE0002", "CODE0003"]);
});

test("gives up after the attempt limit when every code collides", async () => {
  const { rpc, calls } = fakeRpc([{ data: null, error: { code: "23505" } }]);
  assert.deepEqual(await createSession(input, rpc, codes()), { ok: false, reason: "failed" });
  assert.equal(calls.length, SESSION_CODE_ATTEMPTS);
});

test("any other error is final: no retry, so a rolled-back create can't be duplicated", async () => {
  const { rpc, calls } = fakeRpc([{ data: null, error: { code: "P0001", message: "invalid roster" } }]);
  assert.deepEqual(await createSession(input, rpc, codes()), { ok: false, reason: "failed" });
  assert.equal(calls.length, 1);
});

test("a missing RPC is reported as unavailable and not retried", async () => {
  for (const code of ["PGRST202", "42883"]) {
    const { rpc, calls } = fakeRpc([{ data: null, error: { code } }]);
    assert.deepEqual(await createSession(input, rpc, codes()), { ok: false, reason: "unavailable" });
    assert.equal(calls.length, 1);
  }
});

test("a success without an id is treated as a failure, never as a created session", async () => {
  const { rpc } = fakeRpc([{ data: [], error: null }]);
  assert.deepEqual(await createSession(input, rpc, codes()), { ok: false, reason: "failed" });
});

test("a thrown network error is not swallowed here (the form maps it to its connection message)", async () => {
  await assert.rejects(createSession(input, async () => { throw new Error("offline"); }, codes()), /offline/);
});
