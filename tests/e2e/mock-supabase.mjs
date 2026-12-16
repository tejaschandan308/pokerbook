// In-memory stand-in for the subset of Supabase that Pokerbook uses.
// Used only by the E2E checks and screenshot scripts — never by the app at
// runtime. It mirrors the SQL in supabase/migrations closely enough to
// exercise PIN checks, buy-in floors and session ending, and it can inject
// failures and latency so recovery paths can be tested.
//
// It mirrors the HARDENED RPCs and the post-cutover table access (direct
// writes and host_pin reads are refused), so a client that regresses to direct
// table access fails here. It is a MOCK: it does not prove the SQL or the
// hosted configuration is correct. tests/db/ checks the SQL itself.

import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";

const PLAYER_COLUMNS = ["id", "name", "total_buy_ins", "final_chips", "created_at"];

function pgError(status, code, message) {
  return { status, body: { code, message, details: null, hint: null } };
}

export function createMockSupabase() {
  const db = { sessions: [], players: [] };
  const events = new EventEmitter();
  const options = {
    /** rpc name -> number of upcoming calls that should fail */
    failRpc: new Map(),
    /** rpc name -> 1-based call number that should fail (e.g. 2 = second call) */
    failNth: new Map(),
    /** rpc name -> artificial delay in ms */
    delayRpc: new Map(),
    /** delay for every REST read, in ms */
    readDelay: 0,
    /** when true, finalize_session_with_pin exists (pending migration applied —
     *  required for release). Set false to test a database without it. */
    finalizeRpc: true,
    /** when true, create_session_with_players exists (required by this client) */
    createRpc: true,
    /** simulate a player insert failing after the session insert inside the create RPC */
    failCreateAfterSession: false,
    /** number of upcoming create calls that hit a short-code collision (23505) */
    collideCreate: 0,
    /** mirror the post-cutover grants: refuse direct table writes and host_pin/`*` reads on sessions.
     *  Set false only to simulate the pre-cutover database. */
    restrictedTables: true,
    /** fail all REST reads (simulates being offline) */
    failReads: false,
    /** one-shot hook run before the next GET of a table: { table, run() } */
    beforeNextRead: null,
    /** one-shot hook run just before the next call of an RPC executes: { fn, run() } */
    beforeNextRpc: null,
  };
  const calls = [];
  let clock = Date.parse("2026-10-10T19:00:00.000Z");

  function nextTimestamp() {
    clock += 1000;
    return new Date(clock).toISOString();
  }

  function emit(type, table, record, oldRecord) {
    events.emit("change", {
      type,
      table,
      record: record ?? null,
      old_record: oldRecord ?? null,
      commit_timestamp: new Date().toISOString(),
    });
  }

  function seedSession({ name = null, buyIn = 500, pin = null, status = "active", shortCode = null, players = [], endedAt = null }) {
    const session = {
      id: randomUUID(),
      name,
      buy_in_amount: buyIn,
      host_pin: pin,
      short_code: shortCode,
      status,
      created_at: nextTimestamp(),
      ended_at: endedAt,
    };
    db.sessions.push(session);
    for (const p of players) {
      const spec = typeof p === "string" ? { name: p } : p;
      db.players.push({
        id: randomUUID(),
        session_id: session.id,
        name: spec.name,
        total_buy_ins: spec.buyIns ?? 1,
        final_chips: spec.finalChips ?? null,
        created_at: nextTimestamp(),
      });
    }
    return session;
  }

  function playersOf(sessionId) {
    return db.players.filter((p) => p.session_id === sessionId);
  }

  function pinOk(sessionId, pin) {
    const session = db.sessions.find((s) => s.id === sessionId);
    const stored = session?.host_pin ?? null;
    return stored === null || (pin != null && stored === pin);
  }

  /** Mirrors private.assert_host: a missing session raises; PIN-less sessions accept anything. */
  function authorise(sessionId, pin) {
    const session = db.sessions.find((s) => s.id === sessionId);
    if (!session) return pgError(400, "P0001", "session not found");
    return pinOk(sessionId, pin) ? null : pgError(400, "P0001", "invalid pin");
  }

  const normalizeName = (name) => (typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "");

  function project(row, select) {
    if (!select || select === "*") return { ...row };
    const out = {};
    for (const col of select.split(",").map((c) => c.trim())) out[col] = row[col];
    return out;
  }

  function playerRow(p) {
    const out = {};
    for (const col of PLAYER_COLUMNS) out[col] = p[col];
    return out;
  }

  const rpc = {
    pb_host_seats() { return { status: 200, body: [] }; },
    session_has_pin({ p_session_id }) {
      const s = db.sessions.find((x) => x.id === p_session_id);
      return { status: 200, body: Boolean(s && s.host_pin !== null) };
    },
    verify_session_pin({ p_session_id, p_pin }) {
      const s = db.sessions.find((x) => x.id === p_session_id);
      if (!s) return { status: 200, body: false };
      if (s.host_pin === null) return { status: 200, body: true };
      return { status: 200, body: s.host_pin === p_pin };
    },
    add_player_with_pin({ p_session_id, p_pin, p_name }) {
      { const denied = authorise(p_session_id, p_pin); if (denied) return denied; }
      const name = normalizeName(p_name);
      if (!name || name.length > 40) return pgError(400, "P0001", "invalid name");
      if (playersOf(p_session_id).some((x) => normalizeName(x.name).toLowerCase() === name.toLowerCase())) {
        return pgError(400, "P0001", "duplicate name");
      }
      const p = {
        id: randomUUID(),
        session_id: p_session_id,
        name,
        total_buy_ins: 1,
        final_chips: null,
        created_at: nextTimestamp(),
      };
      db.players.push(p);
      emit("INSERT", "players", { ...p });
      return { status: 200, body: [playerRow(p)] };
    },
    adjust_player_buy_in({ player_id, p_delta, p_pin }) {
      const p = db.players.find((x) => x.id === player_id);
      if (!p) return pgError(400, "P0001", "player not found");
      { const denied = authorise(p.session_id, p_pin); if (denied) return denied; }
      if (!Number.isInteger(p_delta) || Math.abs(p_delta) > 100) return pgError(400, "P0001", "invalid delta");
      const old = { ...p };
      p.total_buy_ins = Math.max(1, p.total_buy_ins + p_delta);
      emit("UPDATE", "players", { ...p }, old);
      return { status: 200, body: [playerRow(p)] };
    },
    increment_player_buy_in({ player_id, p_pin }) {
      return rpc.adjust_player_buy_in({ player_id, p_delta: 1, p_pin });
    },
    delete_player_with_pin({ p_player_id, p_session_id, p_pin }) {
      { const denied = authorise(p_session_id, p_pin); if (denied) return denied; }
      const idx = db.players.findIndex((x) => x.id === p_player_id && x.session_id === p_session_id);
      if (idx >= 0) {
        const [old] = db.players.splice(idx, 1);
        emit("DELETE", "players", null, { ...old });
      }
      return { status: 204, body: null };
    },
    update_player_with_pin({ p_player_id, p_session_id, p_pin, p_total_buy_ins, p_final_chips }) {
      { const denied = authorise(p_session_id, p_pin); if (denied) return denied; }
      const p = db.players.find((x) => x.id === p_player_id && x.session_id === p_session_id);
      if (p) {
        const old = { ...p };
        p.total_buy_ins = p_total_buy_ins;
        p.final_chips = p_final_chips;
        emit("UPDATE", "players", { ...p }, old);
      }
      return { status: 204, body: null };
    },
    end_session_with_pin({ p_session_id, p_pin }) {
      { const denied = authorise(p_session_id, p_pin); if (denied) return denied; }
      const s = db.sessions.find((x) => x.id === p_session_id);
      if (s) {
        const old = { ...s };
        s.status = "ended";
        s.ended_at = new Date().toISOString();
        emit("UPDATE", "sessions", { ...s }, old);
      }
      return { status: 204, body: null };
    },
    // Mirrors supabase/pending/20261012000001_create_session_with_players.sql:
    // validates, then writes the session and every player or nothing.
    // options.failCreateAfterSession simulates a player-insert failure to prove
    // the client never sees (or leaves behind) a half-built table.
    create_session_with_players({ p_name, p_buy_in_amount, p_host_pin, p_short_code, p_players }) {
      if (!options.createRpc) {
        return pgError(404, "PGRST202", "Could not find the function public.create_session_with_players");
      }
      const name = typeof p_name === "string" ? p_name.trim() || null : null;
      if (name && name.length > 80) return pgError(400, "P0001", "invalid session name");
      if (!Number.isInteger(p_buy_in_amount) || p_buy_in_amount < 1 || p_buy_in_amount > 1_000_000) {
        return pgError(400, "P0001", "invalid buy-in amount");
      }
      if (typeof p_host_pin !== "string" || !/^[0-9]{4}$/.test(p_host_pin)) return pgError(400, "P0001", "invalid host pin format");
      if (p_short_code != null && !/^[A-Za-z0-9]{8}$/.test(p_short_code)) return pgError(400, "P0001", "invalid short code");
      if (!Array.isArray(p_players) || p_players.length < 2 || p_players.length > 10) return pgError(400, "P0001", "invalid roster");
      const seen = new Set();
      const names = [];
      for (const raw of p_players) {
        const n = typeof raw === "string" ? normalizeName(raw) : "";
        if (!n || n.length > 40) return pgError(400, "P0001", "invalid player name");
        if (seen.has(n.toLowerCase())) return pgError(400, "P0001", "duplicate player name");
        seen.add(n.toLowerCase());
        names.push(n);
      }
      if (options.collideCreate > 0) {
        options.collideCreate -= 1;
        return pgError(409, "23505", "duplicate key value violates unique constraint");
      }
      if (p_short_code && db.sessions.some((x) => x.short_code === p_short_code)) {
        return pgError(409, "23505", "duplicate key value violates unique constraint");
      }
      if (options.failCreateAfterSession) {
        // The session insert "happened" and then a player insert failed: everything rolls back.
        return pgError(500, "XX000", "injected player insert failure");
      }
      const s = {
        id: randomUUID(),
        name,
        buy_in_amount: p_buy_in_amount,
        host_pin: p_host_pin,
        short_code: p_short_code ?? null,
        status: "active",
        created_at: nextTimestamp(),
        ended_at: null,
      };
      db.sessions.push(s);
      for (const n of names) {
        db.players.push({ id: randomUUID(), session_id: s.id, name: n, total_buy_ins: 1, final_chips: null, created_at: nextTimestamp() });
      }
      return { status: 200, body: [{ id: s.id, short_code: s.short_code }] };
    },
    // Mirrors supabase/pending/20261011000000_finalize_session_with_pin.sql.
    // Answers like PostgREST's "function not found" when options.finalizeRpc
    // is false, so the app's behaviour without the migration can be tested.
    finalize_session_with_pin({ p_session_id, p_pin, p_counts }) {
      if (!options.finalizeRpc) {
        return pgError(404, "PGRST202", "Could not find the function public.finalize_session_with_pin");
      }
      { const denied = authorise(p_session_id, p_pin); if (denied) return denied; }
      const s = db.sessions.find((x) => x.id === p_session_id);
      if (!s) return pgError(400, "P0001", "session not found");
      const current = playersOf(p_session_id);
      const counts = Array.isArray(p_counts) ? p_counts : [];
      if (counts.length !== current.length) return pgError(400, "P0001", "players changed");
      let chips = 0;
      let buyIns = 0;
      for (const p of current) {
        const c = counts.find((x) => x.id === p.id);
        if (!c) return pgError(400, "P0001", "players changed");
        if (c.total_buy_ins !== p.total_buy_ins) return pgError(400, "P0001", "buy-ins changed");
        if (!Number.isInteger(c.final_chips) || c.final_chips < 0) return pgError(400, "P0001", "invalid chips");
        chips += c.final_chips;
        buyIns += p.total_buy_ins;
      }
      if (chips !== buyIns * s.buy_in_amount) return pgError(400, "P0001", "counts do not match bank");
      for (const p of current) {
        const old = { ...p };
        p.final_chips = counts.find((x) => x.id === p.id).final_chips;
        emit("UPDATE", "players", { ...p }, old);
      }
      if (s.status !== "ended") {
        const old = { ...s };
        s.status = "ended";
        s.ended_at = new Date().toISOString();
        emit("UPDATE", "sessions", { ...s }, old);
      }
      return { status: 200, body: { status: s.status, ended_at: s.ended_at } };
    },
  };

  function parseFilters(url) {
    const filters = [];
    let select = null;
    let order = null;
    let limit = null;
    for (const [key, value] of url.searchParams) {
      if (key === "select") select = value;
      else if (key === "order") order = value;
      else if (key === "limit") limit = Number(value);
      else if (value.startsWith("eq.")) filters.push([key, value.slice(3)]);
    }
    return { filters, select, order, limit };
  }

  function matches(row, filters) {
    return filters.every(([k, v]) => String(row[k]) === v);
  }

  async function handleRest(req, url, bodyText) {
    const [, , , table] = url.pathname.split("/");
    const wantsObject = (req.headers.accept || "").includes("vnd.pgrst.object");
    const { filters, select, order, limit } = parseFilters(url);

    if (table === "rpc") {
      const fn = url.pathname.split("/")[4];
      const args = bodyText ? JSON.parse(bodyText) : {};
      calls.push({ fn, args });
      const delay = options.delayRpc.get(fn) ?? 0;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const nth = options.failNth.get(fn);
      if (nth !== undefined && calls.filter((c) => c.fn === fn).length === nth) {
        return pgError(500, "XX000", "injected failure");
      }
      const remainingFailures = options.failRpc.get(fn) ?? 0;
      if (remainingFailures > 0) {
        options.failRpc.set(fn, remainingFailures - 1);
        return pgError(500, "XX000", "injected failure");
      }
      if (options.beforeNextRpc && options.beforeNextRpc.fn === fn) {
        const hook = options.beforeNextRpc;
        options.beforeNextRpc = null;
        hook.run();
      }
      const handler = rpc[fn];
      if (!handler) return pgError(404, "PGRST202", `Could not find the function public.${fn}`);
      const result = handler(args);
      if (wantsObject && Array.isArray(result.body)) {
        if (result.body.length !== 1) return pgError(406, "PGRST116", "JSON object requested, multiple (or no) rows returned");
        return { status: 200, body: result.body[0] };
      }
      return result;
    }

    const rows = db[table];
    if (!rows) return pgError(404, "42P01", `relation "public.${table}" does not exist`);

    if (options.restrictedTables) {
      // Post-cutover: anon cannot write either table, and cannot read host_pin
      // (a bare/wildcard select names it, so it is refused too).
      if (req.method !== "GET") {
        calls.push({ fn: `DIRECT ${req.method} ${table}`, args: {} });
        return pgError(403, "42501", `permission denied for table ${table}`);
      }
      if (table === "sessions") {
        const cols = select ? select.split(",").map((c) => c.trim()) : ["*"];
        if (cols.includes("*") || cols.includes("host_pin")) {
          return pgError(403, "42501", "permission denied for table sessions");
        }
      }
    }

    if (req.method === "GET") {
      if (options.failReads) return pgError(503, "PGRST000", "injected read failure");
      if (options.beforeNextRead && options.beforeNextRead.table === table) {
        const hook = options.beforeNextRead;
        options.beforeNextRead = null;
        hook.run();
      }
      // Snapshot first, then delay: a slow response carries stale data, like a real slow network.
      let result = rows.filter((r) => matches(r, filters)).map((r) => ({ ...r }));
      if (options.readDelay) await new Promise((r) => setTimeout(r, options.readDelay));
      if (order) {
        const [col, dir] = order.split(".");
        result = [...result].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (dir === "desc" ? -1 : 1));
      }
      if (limit != null) result = result.slice(0, limit);
      result = result.map((r) => project(r, select));
      if (wantsObject) {
        if (result.length !== 1) return pgError(406, "PGRST116", "JSON object requested, multiple (or no) rows returned");
        return { status: 200, body: result[0] };
      }
      return { status: 200, body: result };
    }

    if (req.method === "POST") {
      const payload = JSON.parse(bodyText || "[]");
      const items = Array.isArray(payload) ? payload : [payload];
      const inserted = [];
      for (const item of items) {
        if (table === "sessions") {
          if (item.short_code && db.sessions.some((s) => s.short_code === item.short_code)) {
            return pgError(409, "23505", "duplicate key value violates unique constraint");
          }
          const s = {
            id: randomUUID(),
            name: item.name ?? null,
            buy_in_amount: item.buy_in_amount,
            host_pin: item.host_pin ?? null,
            short_code: item.short_code ?? null,
            status: "active",
            created_at: nextTimestamp(),
            ended_at: null,
          };
          db.sessions.push(s);
          inserted.push(s);
        } else {
          const p = {
            id: randomUUID(),
            session_id: item.session_id,
            name: item.name,
            total_buy_ins: item.total_buy_ins ?? 1,
            final_chips: item.final_chips ?? null,
            created_at: nextTimestamp(),
          };
          db.players.push(p);
          inserted.push(p);
          emit("INSERT", "players", { ...p });
        }
      }
      const out = inserted.map((r) => project(r, select));
      if (wantsObject) return { status: 201, body: out[0] };
      const wantsReturn = (req.headers.prefer || "").includes("return=representation");
      return { status: 201, body: wantsReturn ? out : null };
    }

    if (req.method === "DELETE") {
      const keep = rows.filter((r) => !matches(r, filters));
      db[table] = keep;
      if (table === "sessions") {
        const ids = new Set(keep.map((s) => s.id));
        db.players = db.players.filter((p) => ids.has(p.session_id));
      }
      return { status: 204, body: null };
    }

    return pgError(405, "PGRST000", "method not allowed");
  }

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin || "*";
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      req.headers["access-control-request-headers"] || "apikey,authorization,content-type,prefer,accept,x-client-info",
    );
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url, "http://127.0.0.1");
    let bodyText = "";
    for await (const chunk of req) bodyText += chunk;

    if (!url.pathname.startsWith("/rest/v1/")) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "not found" }));
      return;
    }

    try {
      const { status, body } = await handleRest(req, url, bodyText);
      if (body === null || status === 204) {
        res.writeHead(status === 200 ? 204 : status);
        res.end();
      } else {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      }
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: "XX000", message: String(err) }));
    }
  });

  return {
    db,
    events,
    options,
    calls,
    seedSession,
    playersOf,
    server,
    reset() {
      db.sessions.length = 0;
      db.players.length = 0;
      calls.length = 0;
      options.failRpc.clear();
      options.failNth.clear();
      options.delayRpc.clear();
      options.readDelay = 0;
      options.finalizeRpc = true;
      options.createRpc = true;
      options.failCreateAfterSession = false;
      options.collideCreate = 0;
      options.restrictedTables = true;
      options.failReads = false;
      options.beforeNextRead = null;
      options.beforeNextRpc = null;
    },
    listen(port = 54321) {
      return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Attach a Phoenix/Supabase Realtime (vsn 2.0.0) emulator to a Playwright
 * BrowserContext. mode:
 *   "ok"     — joins succeed and matching changes are delivered
 *   "silent" — joins succeed but nothing is ever delivered (table not in
 *              the supabase_realtime publication)
 *   "error"  — joins are rejected
 *
 * Like hosted Supabase with RLS enabled, DELETE payloads only carry the
 * primary key, and filtered DELETE bindings receive nothing.
 */
export async function attachRealtime(context, mock, { mode = "ok" } = {}) {
  // Shared across browser contexts so broadcasts reach other "devices".
  mock.realtimeSockets ??= new Set();
  const sockets = mock.realtimeSockets;
  await context.routeWebSocket(/\/realtime\/v1\/websocket/, (ws) => {
    const channels = new Map(); // topic -> { joinRef, bindings: [{id, event, table, filter}] }
    let nextId = 1;
    const state = { ws, channels, mode, owner: context };
    sockets.add(state);

    ws.onMessage((raw) => {
      if (typeof raw !== "string") {
        relayBroadcast(state, decodeBroadcastPush(raw));
        return;
      }
      const [joinRef, ref, topic, event, payload] = JSON.parse(raw);
      const reply = (status, response) => ws.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status, response }]));
      if (topic === "phoenix" && event === "heartbeat") return reply("ok", {});
      if (event === "phx_join") {
        if (mode === "error") return reply("error", { reason: "realtime unavailable" });
        const bindings = (payload?.config?.postgres_changes ?? []).map((b) => ({ ...b, id: nextId++ }));
        channels.set(topic, { joinRef, bindings });
        return reply("ok", { postgres_changes: bindings.map(({ id, event, schema, table, filter }) => ({ id, event, schema, table, filter })) });
      }
      if (event === "phx_leave") {
        channels.delete(topic);
        return reply("ok", {});
      }
      return reply("ok", {});
    });
    ws.onClose(() => sockets.delete(state));
  });

  // realtime-js sends user broadcasts as binary frames:
  // [kind=3, joinRefLen, refLen, topicLen, eventLen, metaLen, encoding, ...strings, payload]
  function decodeBroadcastPush(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] !== 3) return null;
    const [joinRefLen, refLen, topicLen, eventLen, metaLen] = bytes.slice(1, 6);
    let offset = 7 + joinRefLen + refLen;
    const text = (len) => {
      const out = Buffer.from(bytes.slice(offset, offset + len)).toString("utf8");
      offset += len;
      return out;
    };
    const topic = text(topicLen);
    const event = text(eventLen);
    offset += metaLen;
    let payload = {};
    try {
      payload = JSON.parse(Buffer.from(bytes.slice(offset)).toString("utf8") || "{}");
    } catch {
      payload = {};
    }
    return { topic, event, payload };
  }

  function relayBroadcast(sender, message) {
    if (!message || mode === "error") return;
    for (const target of sockets) {
      if (target === sender || target.mode === "error") continue; // broadcast.self is false
      const channel = target.channels.get(message.topic);
      if (!channel) continue;
      target.ws.send(
        JSON.stringify([channel.joinRef, null, message.topic, "broadcast", { type: "broadcast", event: message.event, payload: message.payload }]),
      );
    }
  }

  function deliver(change) {
    if (mode !== "ok") return;
    for (const { ws, channels, owner } of sockets) {
      if (owner !== context) continue;
      for (const [topic, { joinRef, bindings }] of channels) {
        const ids = [];
        for (const b of bindings) {
          if (b.table !== change.table) continue;
          if (b.event !== "*" && b.event !== change.type) continue;
          if (change.type === "DELETE" && b.filter) continue;
          if (b.filter) {
            const [col, rest] = b.filter.split("=");
            const value = rest?.replace(/^eq\./, "");
            const row = change.record ?? change.old_record ?? {};
            if (String(row[col]) !== value) continue;
          }
          ids.push(b.id);
        }
        if (ids.length === 0) continue;
        const oldRecord = change.type === "DELETE" ? { id: change.old_record?.id } : change.old_record ?? {};
        ws.send(
          JSON.stringify([
            joinRef,
            null,
            topic,
            "postgres_changes",
            {
              ids,
              data: {
                type: change.type,
                schema: "public",
                table: change.table,
                commit_timestamp: change.commit_timestamp,
                record: change.record ?? {},
                old_record: oldRecord,
                columns: [],
                errors: null,
              },
            },
          ]),
        );
      }
    }
  }

  mock.events.on("change", deliver);
  return () => mock.events.off("change", deliver);
}
