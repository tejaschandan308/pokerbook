// LOCAL database acceptance checks for the access-control correction.
//
// Runs the repo's SQL (supabase/migrations + supabase/pending) in PGlite, an
// in-process WebAssembly build of real PostgreSQL, over the RECONSTRUCTED base
// schema in tests/db/base-schema.sql, with synthetic data only. It switches to
// the actual `anon` and `authenticated` roles (SET ROLE), so grants, column
// privileges, RLS policies, SECURITY DEFINER and search_path behave as
// PostgreSQL implements them.
//
// What this proves: the proposed configuration, locally, on one connection.
// What it does NOT prove: hosted installation, the Supabase API (PostgREST)
// schema cache or role mapping, Realtime delivery, or true multi-connection
// concurrency. Nothing here touches a real project.
//
// Run: npm run test:db

import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sql = (...parts) => readFileSync(join(root, ...parts), "utf8");

const ROLES = ["anon", "authenticated"];
const EXPECTED_RPCS = [
  "add_player_with_pin(uuid,text,text)",
  "adjust_player_buy_in(uuid,integer,text)",
  "create_session_with_players(text,integer,text,text,jsonb)",
  "delete_player_with_pin(uuid,uuid,text)",
  "end_session_with_pin(uuid,text)",
  "finalize_session_with_pin(uuid,text,jsonb)",
  "increment_player_buy_in(uuid,text)",
  "session_has_pin(uuid)",
  "update_player_with_pin(uuid,uuid,text,integer,numeric)",
  "verify_session_pin(uuid,text)",
];

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// Synthetic fixtures. PINs are fake and used only in this file.
const S_A = id(1); // PIN 1234, Aman + Bina
const S_B = id(2); // PIN 5678, Chet + Dev
const S_L = id(3); // legacy PIN-less, Esha + Farid
const MISSING = id(99);
const P = { aman: id(11), bina: id(12), chet: id(21), dev: id(22), esha: id(31), farid: id(32) };

const db = new PGlite();

/* ─── helpers ─────────────────────────────────────────────────────────── */

async function run(role, text, params = []) {
  if (role) await db.exec(`SET ROLE ${role}`);
  try {
    if (params.length === 0) {
      // Simple protocol: allows several statements (SQL files, DDL batches).
      const results = await db.exec(text);
      const last = results[results.length - 1] ?? { rows: [] };
      return { ok: true, rows: last.rows, count: last.affectedRows ?? last.rows.length };
    }
    const res = await db.query(text, params);
    return { ok: true, rows: res.rows, count: res.affectedRows ?? res.rows.length };
  } catch (error) {
    // A failed statement aborts any open transaction; leave the connection usable.
    await db.exec("ROLLBACK").catch(() => {});
    return { ok: false, code: error.code, message: error.message ?? String(error) };
  } finally {
    if (role) await db.exec("RESET ROLE").catch(() => {});
  }
}

const owner = (text, params) => run("pb_owner", text, params);

/** Calls public.<signature> as `role`, casting each argument to the declared type. */
async function rpc(role, signature, args) {
  const [name, types] = signature.replace(")", "").split("(");
  const typeList = types ? types.split(",") : [];
  const placeholders = typeList.map((t, i) => `$${i + 1}::${t}`).join(", ");
  return run(role, `select * from public.${name}(${placeholders})`, args);
}

function assertRaises(result, pattern, label = "") {
  assert.equal(result.ok, false, `${label} expected an error but it succeeded: ${JSON.stringify(result.rows)}`);
  assert.match(result.message, pattern, label);
}

async function seed() {
  const r = await owner(`
    truncate public.players, public.sessions cascade;
    insert into public.sessions (id, name, buy_in_amount, host_pin, short_code) values
      ('${S_A}', 'Synthetic A', 500, '1234', 'AaaaAaaa'),
      ('${S_B}', 'Synthetic B', 100, '5678', 'BbbbBbbb'),
      ('${S_L}', 'Legacy no PIN', 200, null, 'LlllLlll');
    insert into public.players (id, session_id, name, total_buy_ins, created_at) values
      ('${P.aman}', '${S_A}', 'Aman', 1, now() - interval '2 second'),
      ('${P.bina}', '${S_A}', 'Bina', 1, now() - interval '1 second'),
      ('${P.chet}', '${S_B}', 'Chet', 1, now() - interval '2 second'),
      ('${P.dev}',  '${S_B}', 'Dev',  1, now() - interval '1 second'),
      ('${P.esha}', '${S_L}', 'Esha', 1, now() - interval '2 second'),
      ('${P.farid}','${S_L}', 'Farid',1, now() - interval '1 second');`);
  assert.ok(r.ok, r.message);
}

async function snapshot() {
  const r = await owner(`
    select
      (select coalesce(jsonb_agg(to_jsonb(s) order by s.id), '[]') from public.sessions s) as sessions,
      (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]') from public.players p) as players`);
  assert.ok(r.ok, r.message);
  return JSON.stringify(r.rows[0]);
}

async function unchanged(label, action) {
  const before = await snapshot();
  const result = await action();
  assert.equal(await snapshot(), before, `${label}: data changed`);
  return result;
}

const player = async (pid) => (await owner("select * from public.players where id = $1", [pid])).rows[0];
const countRows = async (table) => Number((await owner(`select count(*) as n from public.${table}`)).rows[0].n);

async function applyFile(...parts) {
  const text = sql(...parts);
  const r = await owner(text);
  assert.ok(r.ok, `${parts.join("/")}: ${r.message}`);
}

async function verifyRows() {
  const r = await owner(sql("supabase", "pending", "verify_after_apply.sql"));
  assert.ok(r.ok, r.message);
  return r.rows;
}

/* ─── build the database in release order ─────────────────────────────── */

before(async () => {
  await db.exec(sql("tests", "db", "base-schema.sql"));
  for (const file of readdirSync(join(root, "supabase", "migrations")).filter(name => name < "20261216125403").sort()) {
    await applyFile("supabase", "migrations", file);
  }
  await seed();
});

after(async () => {
  await db.close();
});

/* ─── Stage 0: what exists today (negative control) ───────────────────── */

describe("stage 0 · reconstructed deployed state reproduces the reported exposure", () => {
  test("anon reads host_pin, writes rows directly and deletes them", async () => {
    // This proves the harness can see the problem; it is not a hosted exploit.
    const pin = await run("anon", "select host_pin from public.sessions where id = $1", [S_A]);
    assert.ok(pin.ok);
    assert.equal(pin.rows[0].host_pin, "1234");
    const star = await run("authenticated", "select * from public.sessions where id = $1", [S_A]);
    assert.ok(star.ok && "host_pin" in star.rows[0]);

    const upd = await run("anon", "update public.players set total_buy_ins = 99 where id = $1", [P.aman]);
    assert.ok(upd.ok && upd.count === 1);
    const del = await run("authenticated", "delete from public.players where id = $1", [P.bina]);
    assert.ok(del.ok && del.count === 1);
    await seed();
  });

  test("existing RPCs are SECURITY INVOKER and executable by anon", async () => {
    const r = await owner(`
      select p.proname, p.prosecdef from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('add_player_with_pin', 'adjust_player_buy_in', 'verify_session_pin')
      order by 1`);
    assert.deepEqual(r.rows.map((x) => x.prosecdef), [false, false, false]);
    assert.ok((await owner("select has_function_privilege('anon','public.verify_session_pin(uuid,text)','EXECUTE') as x")).rows[0].x);
  });

  test("preflight inventory SQL runs end to end and returns metadata only", async () => {
    const results = await db.exec(sql("supabase", "pending", "inventory_checks.sql"));
    assert.ok(results.length >= 20, "every statement executed");
    const text = JSON.stringify(results.map((r) => r.rows));
    assert.doesNotMatch(text, /1234|5678|Synthetic|Aman|Chet|Esha/, "no PINs, names or row data in the output");
    // It reports the exposure it is meant to find: anon can read host_pin and write.
    const access = results.flatMap((r) => r.rows).find((row) => row && "host_pin_select" in row && row.rolname === "anon");
    assert.equal(access.host_pin_select, true);
    assert.equal(access.players_update, true);
  });

  test("deployed verify_session_pin treats an absent session as PIN-less (the behaviour being fixed)", async () => {
    const r = await rpc("anon", "verify_session_pin(uuid,text)", [MISSING, null]);
    assert.equal(r.rows[0].verify_session_pin, true);
  });
});

/* ─── Stage 1: additive SQL only. Hardened RPCs, NOT yet secure ───────── */

describe("stage 1 · additive SQL applied, cutover NOT applied", () => {
  before(async () => {
    await applyFile("supabase", "migrations", "20261216125403_finalize_session_with_pin.sql");
    await applyFile("supabase", "migrations", "20261216125420_harden_host_rpcs.sql");
    await applyFile("supabase", "migrations", "20261216125430_create_session_with_players.sql");
    await seed();
  });

  test("exposure is unchanged: additive phase is not a security fix", async () => {
    const pin = await run("anon", "select host_pin from public.sessions where id = $1", [S_A]);
    assert.ok(pin.ok && pin.rows[0].host_pin === "1234");
    const upd = await run("anon", "update public.players set name = 'x' where id = $1", [P.aman]);
    assert.ok(upd.ok && upd.count === 1);
    await seed();
  });

  test("verify_after_apply: function checks pass, table-access checks still fail (exposure remains)", async () => {
    const rows = await verifyRows();
    const failing = rows.filter((r) => !r.ok).map((r) => r.check_name);
    assert.ok(failing.length > 0 && failing.every((n) => n.startsWith("TABLE ACCESS")), failing.join(" | "));
    assert.ok(failing.some((n) => /cannot read sessions\.host_pin/.test(n)));
    assert.ok(rows.filter((r) => !r.check_name.startsWith("TABLE ACCESS")).every((r) => r.ok));
  });

  test("cutover refuses to run while a required function is missing", async () => {
    await owner("drop function public.create_session_with_players(text,integer,text,text,jsonb)");
    const r = await owner(sql("supabase", "migrations", "20261216125518_restrict_table_access.sql"));
    assertRaises(r, /cutover blocked: public\.create_session_with_players/);
    // The failed script aborted its transaction; clean up and confirm nothing was revoked.
    await owner("rollback");
    assert.ok((await run("anon", "select host_pin from public.sessions limit 1")).ok);
    await applyFile("supabase", "migrations", "20261216125430_create_session_with_players.sql");
  });

  rpcSuite("stage 1");
});

/* ─── Stage 2: cutover applied ────────────────────────────────────────── */

describe("stage 2 · restrictive cutover applied", () => {
  before(async () => {
    await applyFile("supabase", "migrations", "20261216125518_restrict_table_access.sql");
    await seed();
  });

  test("verify_after_apply: every check is true after the cutover", async () => {
    const rows = await verifyRows();
    assert.ok(rows.length >= 40);
    assert.deepEqual(rows.filter((r) => !r.ok), []);
  });

  test("cutover is idempotent (re-running changes nothing and still passes its own checks)", async () => {
    await applyFile("supabase", "migrations", "20261216125518_restrict_table_access.sql");
  });

  /* 1 ─ host_pin is unreadable; safe reads and share links still work */
  describe("1 · reads", () => {
    for (const role of ROLES) {
      test(`${role}: cannot read host_pin by any spelling`, async () => {
        const attempts = [
          "select host_pin from public.sessions",
          "select * from public.sessions",
          "select s.* from public.sessions s",
          "select id from public.sessions where host_pin = '1234'", // filter oracle
          "select id from public.sessions where host_pin like '1%'",
          "select id from public.sessions order by host_pin",
          "select count(*) from public.sessions group by host_pin",
          "select to_jsonb(s) from public.sessions s",
          "select row_to_json(s) from public.sessions s",
          "select s from public.sessions s", // whole-row reference
          "select (s).host_pin from public.sessions s",
          "select * from (select host_pin from public.sessions) t",
          "with t as (select * from public.sessions) select * from t",
        ];
        for (const attempt of attempts) {
          const r = await run(role, attempt);
          assert.equal(r.ok, false, `should be denied: ${attempt}`);
          assert.equal(r.code, "42501", attempt);
        }
      });

      test(`${role}: safe explicit reads and both link styles still work`, async () => {
        const bySession = await run(role, "select id,name,buy_in_amount,short_code,status,ended_at from public.sessions where id = $1", [S_A]);
        assert.ok(bySession.ok, bySession.message);
        assert.equal(bySession.rows[0].name, "Synthetic A");
        assert.ok(!("host_pin" in bySession.rows[0]));

        const byCode = await run(role, "select id,status from public.sessions where short_code = $1", ["AaaaAaaa"]);
        assert.ok(byCode.ok && byCode.rows[0].id === S_A);

        const players = await run(role, "select id,name,total_buy_ins,final_chips,created_at from public.players where session_id = $1 order by created_at asc", [S_A]);
        assert.ok(players.ok, players.message);
        assert.deepEqual(players.rows.map((r) => r.name), ["Aman", "Bina"]);

        const noPin = await run(role, "select id,name,buy_in_amount,status from public.sessions where id = $1", [S_L]);
        assert.ok(noPin.ok && noPin.rows.length === 1); // legacy PIN-less session still readable
      });
    }

    test("public listing is intentional: anon can enumerate sessions and players (documented, not private)", async () => {
      const r = await run("anon", "select id from public.sessions");
      assert.equal(r.rows.length, 3);
      const p = await run("anon", "select id from public.players");
      assert.equal(p.rows.length, 6);
    });

    test("no public function returns host_pin or the sessions row type", async () => {
      const r = await owner(`
        select p.oid::regprocedure::text as fn, p.prorettype::regtype::text as ret,
               p.proargnames, p.proargmodes, p.proallargtypes::regtype[]::text[] as types
        from pg_proc p
        where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'EXECUTE')`);
      for (const row of r.rows) {
        assert.doesNotMatch(row.ret, /sessions/, row.fn);
        const outNames = (row.proargnames ?? []).filter((_, i) => (row.proargmodes ?? [])[i] === "t");
        assert.ok(!outNames.includes("host_pin"), row.fn);
        assert.ok(!(row.types ?? []).some((t) => /sessions/.test(t)), row.fn);
      }
    });

    test("privileged access is preserved: owner and service_role still read host_pin", async () => {
      assert.equal((await owner("select host_pin from public.sessions where id = $1", [S_A])).rows[0].host_pin, "1234");
      const sr = await run("service_role", "select host_pin from public.sessions where id = $1", [S_A]);
      assert.ok(sr.ok && sr.rows[0].host_pin === "1234");
      const upd = await run("service_role", "update public.players set name = name where id = $1", [P.aman]);
      assert.ok(upd.ok && upd.count === 1);
    });
  });

  /* 2 ─ direct writes are denied; the data does not change */
  describe("2 · direct writes", () => {
    const writes = (S, PL) => [
      `insert into public.sessions (buy_in_amount, host_pin) values (500, '0000')`,
      `insert into public.players (session_id, name) values ('${S}', 'Mallory')`,
      `update public.sessions set host_pin = null where id = '${S}'`,
      `update public.sessions set status = 'ended' where id = '${S}'`,
      `update public.players set total_buy_ins = 50 where id = '${PL}'`,
      `update public.players set final_chips = 1 where id = '${PL}'`,
      `delete from public.players where id = '${PL}'`,
      `delete from public.sessions where id = '${S}'`,
      `truncate public.players`,
      `truncate public.sessions cascade`,
    ];
    for (const role of ROLES) {
      test(`${role}: every direct INSERT/UPDATE/DELETE/TRUNCATE is denied and rows are untouched`, async () => {
        await seed();
        await unchanged(role, async () => {
          for (const statement of writes(S_A, P.aman)) {
            const r = await run(role, statement);
            assert.equal(r.ok, false, `should be denied: ${statement}`);
            assert.equal(r.code, "42501", statement);
          }
        });
      });
    }

    test("table-level, column-level and PUBLIC/inherited privileges are all gone", async () => {
      const cols = await owner(`
        select c.relname as tbl, a.attname as col from pg_attribute a join pg_class c on c.oid = a.attrelid
        where c.relnamespace = 'public'::regnamespace and c.relname in ('sessions','players')
          and a.attnum > 0 and not a.attisdropped`);
      assert.ok(cols.rows.length >= 11);
      for (const role of ROLES) {
        for (const tbl of ["sessions", "players"]) {
          for (const priv of ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "SELECT"]) {
            const r = await owner("select has_table_privilege($1, $2, $3) as x", [role, `public.${tbl}`, priv]);
            assert.equal(r.rows[0].x, false, `${role} ${priv} on ${tbl}`);
          }
        }
        for (const { tbl, col } of cols.rows) {
          for (const priv of ["INSERT", "UPDATE", "REFERENCES"]) {
            const r = await owner("select has_column_privilege($1, $2, $3, $4) as x", [role, `public.${tbl}`, col, priv]);
            assert.equal(r.rows[0].x, false, `${role} ${priv} on ${tbl}.${col}`);
          }
        }
        assert.equal((await owner("select has_column_privilege($1,'public.sessions','host_pin','SELECT') as x", [role])).rows[0].x, false);
      }
      // No ACL entry for PUBLIC (grantee 0) or for anon/authenticated beyond the safe SELECT columns.
      const publicAcl = await owner(`
        select c.relname, 'table' as kind, null as col from pg_class c, aclexplode(c.relacl) a
          where c.relnamespace = 'public'::regnamespace and c.relname in ('sessions','players') and a.grantee = 0
        union all
        select c.relname, 'column', t.attname from pg_attribute t join pg_class c on c.oid = t.attrelid, aclexplode(t.attacl) a
          where c.relnamespace = 'public'::regnamespace and c.relname in ('sessions','players') and a.grantee = 0`);
      assert.deepEqual(publicAcl.rows, []);
      const granted = await owner(`
        select c.relname as tbl, t.attname as col, a.privilege_type as priv, a.grantee::regrole::text as grantee
        from pg_attribute t join pg_class c on c.oid = t.attrelid, aclexplode(t.attacl) a
        where c.relnamespace = 'public'::regnamespace and c.relname in ('sessions','players')
          and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
        order by 1,2,3,4`);
      assert.ok(granted.rows.every((g) => g.priv === "SELECT"));
      assert.ok(!granted.rows.some((g) => g.col === "host_pin"));
      const sessionCols = [...new Set(granted.rows.filter((g) => g.tbl === "sessions").map((g) => g.col))].sort();
      assert.deepEqual(sessionCols, ["buy_in_amount", "ended_at", "id", "name", "short_code", "status"]);
      const playerCols = [...new Set(granted.rows.filter((g) => g.tbl === "players").map((g) => g.col))].sort();
      assert.deepEqual(playerCols, ["created_at", "final_chips", "id", "name", "session_id", "total_buy_ins"]);
    });

    test("policies are read-only: even if a write privilege came back, RLS still blocks it", async () => {
      const pol = await owner("select tablename, cmd, roles::text[] as roles, qual from pg_policies where schemaname='public' order by 1");
      assert.deepEqual(pol.rows.map((p) => `${p.tablename}:${p.cmd}`), ["players:SELECT", "sessions:SELECT"]);
      await seed();
      const before = await snapshot();
      await owner("begin");
      await owner("grant update, delete, insert on public.players to anon");
      const upd = await run("anon", "update public.players set total_buy_ins = 77 where id = $1", [P.aman]);
      const del = await run("anon", "delete from public.players where id = $1", [P.bina]);
      const ins = await run("anon", "insert into public.players (session_id, name) values ($1, 'Mallory')", [S_A]);
      await owner("rollback");
      assert.ok(upd.ok && upd.count === 0, "update matched no rows under RLS");
      assert.ok(del.ok && del.count === 0, "delete matched no rows under RLS");
      assert.equal(ins.ok, false);
      assert.equal(ins.code, "42501"); // new row violates row-level security policy
      assert.equal(await snapshot(), before);
    });
  });

  rpcSuite("stage 2");

  /* 7 ─ definer hygiene */
  describe("7 · SECURITY DEFINER functions cannot be redirected", () => {
    test("every app RPC: definer, fixed empty search_path, pb_owner, executable by anon+authenticated only", async () => {
      const r = await owner(`
        select p.oid::regprocedure::text as fn, p.prosecdef, p.proconfig,
               pg_get_userbyid(p.proowner) as owner,
               has_function_privilege('anon', p.oid, 'EXECUTE') as anon_x,
               has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_x,
               exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public_x
        from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`);
      const names = r.rows.map((x) => x.fn.replace(/^public\./, "").replace(/ /g, ""));
      assert.deepEqual(names, [...EXPECTED_RPCS].sort(), "no unrelated function is exposed in public");
      for (const row of r.rows) {
        assert.equal(row.prosecdef, true, row.fn);
        assert.ok(row.proconfig.some((c) => c === 'search_path=""'), `${row.fn} search_path: ${row.proconfig}`);
        assert.equal(row.owner, "pb_owner", row.fn);
        assert.ok(row.anon_x && row.auth_x, row.fn);
        assert.equal(row.public_x, false, `${row.fn} must not be executable via PUBLIC`);
      }
    });

    test("private helpers are not callable by anon/authenticated and not exposed", async () => {
      for (const role of ROLES) {
        const direct = await run(role, "select private.assert_host($1::uuid, null, false)", [S_A]);
        assert.equal(direct.ok, false);
        assert.equal(direct.code, "42501");
        const norm = await run(role, "select private.normalize_name('x')");
        assert.equal(norm.ok, false);
      }
      const fns = await owner(`
        select p.oid::regprocedure::text as fn, has_function_privilege('anon', p.oid, 'EXECUTE') as x
        from pg_proc p where p.pronamespace = 'private'::regnamespace`);
      assert.ok(fns.rows.length >= 2 && fns.rows.every((f) => f.x === false));
    });

    test("a caller-controlled search_path cannot redirect the definer functions", async () => {
      await seed();
      // Attacker-controlled schema with look-alike tables where the PIN check
      // would pass (host_pin NULL) and a PIN-less session id for the target.
      await owner("create schema evil; grant usage, create on schema evil to anon; grant usage on schema evil to public");
      await run("anon", `
        create table evil.sessions (id uuid, host_pin text, buy_in_amount int, status text, ended_at timestamptz);
        create table evil.players  (id uuid default gen_random_uuid(), session_id uuid, name text, total_buy_ins int default 1, final_chips int, created_at timestamptz default now());
        insert into evil.sessions values ('${S_A}', null, 500, 'active', null);
        create function evil.lower(text) returns text language sql as $f$ select 'hijacked'::text $f$;
        create function evil.char_length(text) returns int language sql as $f$ select 1 $f$;
        grant all on evil.sessions, evil.players to public; -- an attacker makes the look-alikes usable by the victim function's owner`);

      // Negative control: a definer function WITHOUT a fixed search_path IS hijacked.
      await owner(`
        create function public.vuln_add(p_session_id uuid, p_pin text, p_name text) returns void
        language plpgsql security definer as $f$
        declare stored text;
        begin
          select host_pin into stored from sessions where id = p_session_id;
          if stored is not null and (p_pin is null or stored <> p_pin) then raise exception 'invalid pin'; end if;
          insert into players (session_id, name) values (p_session_id, p_name);
        end $f$;
        grant execute on function public.vuln_add(uuid,text,text) to anon;`);
      await db.exec("SET ROLE anon");
      await db.exec("SET search_path = evil, public");
      const vuln = await db.query("select public.vuln_add($1::uuid, null, 'Mallory')", [S_A]).then(() => "hijacked", () => "blocked");
      await db.exec("RESET search_path; RESET ROLE");
      assert.equal(vuln, "hijacked", "control: an unprotected definer function is redirected");
      assert.equal((await owner("select count(*)::int as n from evil.players where name = 'Mallory'")).rows[0].n, 1);
      await owner("drop function public.vuln_add(uuid,text,text); truncate evil.players");

      // The real functions, same hostile path: PIN still required, nothing lands in evil.* or public.*.
      const before = await snapshot();
      await db.exec("SET ROLE anon");
      await db.exec("SET search_path = evil, public");
      const calls = [
        db.query("select * from public.add_player_with_pin($1::uuid, null, 'Mallory')", [S_A]),
        db.query("select * from public.adjust_player_buy_in($1::uuid, 5, null)", [P.aman]),
        db.query("select public.delete_player_with_pin($1::uuid, $2::uuid, null)", [P.aman, S_A]),
        db.query("select public.end_session_with_pin($1::uuid, null)", [S_A]),
        db.query("select * from public.update_player_with_pin($1::uuid, $2::uuid, null, 9, 9)", [P.aman, S_A]),
        db.query("select public.finalize_session_with_pin($1::uuid, null, '[]'::jsonb)", [S_A]),
      ];
      const settled = await Promise.allSettled(calls);
      await db.exec("RESET search_path; RESET ROLE");
      assert.ok(settled.every((s) => s.status === "rejected" && /invalid pin/.test(String(s.reason?.message))), JSON.stringify(settled.map((s) => s.reason?.message)));
      assert.equal(await snapshot(), before);
      assert.equal((await owner("select count(*)::int as n from evil.players")).rows[0].n, 0);

      // With the right PIN under the hostile path it writes to public.*, never evil.*.
      await db.exec("SET ROLE anon");
      await db.exec("SET search_path = evil, public");
      const good = await db.query("select * from public.add_player_with_pin($1::uuid, '1234', 'Ravi')", [S_A]);
      await db.exec("RESET search_path; RESET ROLE");
      assert.equal(good.rows[0].name, "Ravi");
      assert.equal((await owner("select count(*)::int as n from evil.players")).rows[0].n, 0);
      await owner("drop schema evil cascade");
    });
  });

  /* 6 (tail) ─ the atomic RPC missing */
  describe("6 · finalize RPC missing", () => {
    test("calling a missing finalize function is refused and every count is retained", async () => {
      await seed();
      await owner("update public.players set final_chips = 123 where id = $1", [P.aman]);
      await owner("drop function public.finalize_session_with_pin(uuid,text,jsonb)");
      const before = await snapshot();
      const r = await rpc("anon", "finalize_session_with_pin(uuid,text,jsonb)", [S_A, "1234", "[]"]).catch((e) => ({ ok: false, message: String(e) }));
      assert.equal(r.ok, false);
      assert.equal(r.code, "42883"); // PostgREST surfaces this as PGRST202; the client treats 42883/PGRST202 as "unavailable"
      assert.equal(await snapshot(), before);
      assert.equal((await player(P.aman)).final_chips, 123);
      await applyFile("supabase", "migrations", "20261216125403_finalize_session_with_pin.sql");
    });
  });
});

/* ─── RPC behaviour, run before AND after the cutover ─────────────────── */

function rpcSuite(stage) {
  describe(`${stage} · RPC behaviour (3,4,5,6)`, () => {
    before(seed);

    /* 3 ─ atomic creation */
    describe("3 · create_session_with_players", () => {
      const create = (role, args) => rpc(role, "create_session_with_players(text,integer,text,text,jsonb)", args);

      for (const role of ROLES) {
        test(`${role}: creates session + roster in one call and returns no PIN`, async () => {
          const r = await create(role, ["  Friday   night ", 500, "4321", "ZzzzZzz1", JSON.stringify(["  Zara  ", "Yusuf", "xavier   lee"])]);
          assert.ok(r.ok, r.message);
          assert.deepEqual(Object.keys(r.rows[0]).sort(), ["id", "short_code"]);
          assert.equal(r.rows[0].short_code, "ZzzzZzz1");
          assert.doesNotMatch(JSON.stringify(r.rows), /4321/);

          const created = (await owner("select * from public.sessions where id = $1", [r.rows[0].id])).rows[0];
          assert.equal(created.name, "Friday   night"); // ends trimmed, inner spacing kept (as the form did)
          assert.equal(created.host_pin, "4321");
          assert.equal(created.status, "active");
          const players = (await owner("select name, total_buy_ins, created_at from public.players where session_id = $1 order by created_at", [created.id])).rows;
          assert.deepEqual(players.map((p) => p.name), ["Zara", "Yusuf", "xavier lee"]);
          assert.ok(players.every((p) => p.total_buy_ins === 1));
          const times = players.map((p) => +new Date(p.created_at));
          assert.ok(times[0] < times[1] && times[1] < times[2], "roster order is deterministic");
          await owner("delete from public.sessions where id = $1", [created.id]);
        });
      }

      test("blank session name becomes NULL", async () => {
        const r = await create("anon", ["   ", 100, "0000", null, JSON.stringify(["A", "B"])]);
        assert.ok(r.ok, r.message);
        assert.equal((await owner("select name from public.sessions where id = $1", [r.rows[0].id])).rows[0].name, null);
        await owner("delete from public.sessions where id = $1", [r.rows[0].id]);
      });

      const bad = [
        ["buy-in 0", ["x", 0, "1234", "Qqqqqqq1", '["A","B"]'], /invalid buy-in/],
        ["negative buy-in", ["x", -5, "1234", "Qqqqqqq1", '["A","B"]'], /invalid buy-in/],
        ["null buy-in", ["x", null, "1234", "Qqqqqqq1", '["A","B"]'], /invalid buy-in/],
        ["huge buy-in", ["x", 1000001, "1234", "Qqqqqqq1", '["A","B"]'], /invalid buy-in/],
        ["3-digit PIN", ["x", 500, "123", "Qqqqqqq1", '["A","B"]'], /invalid host pin/],
        ["letter PIN", ["x", 500, "12a4", "Qqqqqqq1", '["A","B"]'], /invalid host pin/],
        ["no PIN", ["x", 500, null, "Qqqqqqq1", '["A","B"]'], /invalid host pin/],
        ["short code too short", ["x", 500, "1234", "abc", '["A","B"]'], /invalid short code/],
        ["short code symbols", ["x", 500, "1234", "abc!defg", '["A","B"]'], /invalid short code/],
        ["session name too long", ["x".repeat(81), 500, "1234", "Qqqqqqq1", '["A","B"]'], /invalid session name/],
        ["one player", ["x", 500, "1234", "Qqqqqqq1", '["A"]'], /invalid roster/],
        ["eleven players", ["x", 500, "1234", "Qqqqqqq1", JSON.stringify(Array.from({ length: 11 }, (_, i) => `P${i}`))], /invalid roster/],
        ["roster not an array", ["x", 500, "1234", "Qqqqqqq1", '{"a":1}'], /invalid roster/],
        ["null roster", ["x", 500, "1234", "Qqqqqqq1", null], /invalid roster/],
        ["blank player", ["x", 500, "1234", "Qqqqqqq1", '["A","   "]'], /invalid player name/],
        ["non-string player", ["x", 500, "1234", "Qqqqqqq1", '["A",7]'], /invalid player name/],
        ["null player", ["x", 500, "1234", "Qqqqqqq1", '["A",null]'], /invalid player name/],
        ["player name too long", ["x", 500, "1234", "Qqqqqqq1", JSON.stringify(["A", "n".repeat(41)])], /invalid player name/],
        ["case-insensitive duplicate", ["x", 500, "1234", "Qqqqqqq1", '["Aman"," AMAN "]'], /duplicate player name/],
        ["whitespace-collapsed duplicate", ["x", 500, "1234", "Qqqqqqq1", '["Aman  Kumar","aman kumar"]'], /duplicate player name/],
      ];
      for (const [label, args, pattern] of bad) {
        test(`rejects ${label} and writes nothing`, async () => {
          await unchanged(label, async () => assertRaises(await create("anon", args), pattern, label));
        });
      }

      test("a player insert failing mid-roster rolls back the session and earlier players", async () => {
        await owner(`
          create function public.test_boom() returns trigger language plpgsql as $f$
          begin if new.name = 'Boom' then raise exception 'boom: simulated player insert failure'; end if; return new; end $f$;
          create trigger test_boom before insert on public.players for each row execute function public.test_boom();`);
        try {
          await unchanged("boom", async () => {
            const r = await create("anon", ["x", 500, "1234", "Boomxxx1", JSON.stringify(["Zed", "Boom", "Late"])]);
            assertRaises(r, /boom: simulated/);
          });
          assert.equal((await owner("select count(*)::int as n from public.sessions where short_code = 'Boomxxx1'")).rows[0].n, 0);
          assert.equal((await owner("select count(*)::int as n from public.players where name in ('Zed','Late')")).rows[0].n, 0);
        } finally {
          await owner("drop trigger test_boom on public.players; drop function public.test_boom()");
        }
      });

      test("a short-code collision raises 23505 (so the client can retry) and leaves nothing behind", async () => {
        const first = await create("anon", ["one", 100, "1111", "Dupdupd1", '["A","B"]']);
        assert.ok(first.ok);
        const sessions = await countRows("sessions");
        const players = await countRows("players");
        const second = await create("anon", ["two", 100, "2222", "Dupdupd1", '["C","D"]']);
        assert.equal(second.ok, false);
        assert.equal(second.code, "23505");
        assert.equal(await countRows("sessions"), sessions);
        assert.equal(await countRows("players"), players);
        const third = await create("anon", ["two", 100, "2222", "Dupdupd2", '["C","D"]']);
        assert.ok(third.ok, third.message);
        await owner("delete from public.sessions where short_code like 'Dupdupd%'");
      });
    });

    /* 4 ─ unauthorised or malformed mutations change nothing */
    describe("4 · missing/wrong PIN, missing objects, wrong-session players, bad input", () => {
      const mutations = (pin, session, playerId) => [
        ["add_player_with_pin(uuid,text,text)", [session, pin, "Mallory"]],
        ["adjust_player_buy_in(uuid,integer,text)", [playerId, 1, pin]],
        ["increment_player_buy_in(uuid,text)", [playerId, pin]],
        ["delete_player_with_pin(uuid,uuid,text)", [playerId, session, pin]],
        ["update_player_with_pin(uuid,uuid,text,integer,numeric)", [playerId, session, pin, 9, 9]],
        ["end_session_with_pin(uuid,text)", [session, pin]],
        ["finalize_session_with_pin(uuid,text,jsonb)", [session, pin, JSON.stringify([{ id: playerId, total_buy_ins: 1, final_chips: 500 }])]],
      ];

      for (const role of ROLES) {
        test(`${role}: wrong and missing PIN on a protected session`, async () => {
          await seed();
          await unchanged("pin", async () => {
            for (const pin of ["0000", "123", "", null, "1234 ", "' or true --"]) {
              for (const [sig, args] of mutations(pin, S_A, P.aman)) {
                assertRaises(await rpc(role, sig, args), /invalid pin/, `${sig} pin=${JSON.stringify(pin)}`);
              }
            }
          });
        });
      }

      test("the PIN of one session does not authorise another session", async () => {
        await seed();
        await unchanged("cross", async () => {
          for (const [sig, args] of mutations("1234", S_B, P.chet)) {
            assertRaises(await rpc("anon", sig, args), /invalid pin/, sig);
          }
        });
      });

      test("a missing session is not treated as PIN-less", async () => {
        await seed();
        await unchanged("missing session", async () => {
          assertRaises(await rpc("anon", "add_player_with_pin(uuid,text,text)", [MISSING, null, "Mallory"]), /session not found/);
          assertRaises(await rpc("anon", "add_player_with_pin(uuid,text,text)", [MISSING, "1234", "Mallory"]), /session not found/);
          assertRaises(await rpc("anon", "delete_player_with_pin(uuid,uuid,text)", [P.aman, MISSING, null]), /session not found/);
          assertRaises(await rpc("anon", "end_session_with_pin(uuid,text)", [MISSING, null]), /session not found/);
          assertRaises(await rpc("anon", "update_player_with_pin(uuid,uuid,text,integer,numeric)", [P.aman, MISSING, null, 2, 5]), /session not found/);
          assertRaises(await rpc("anon", "finalize_session_with_pin(uuid,text,jsonb)", [MISSING, null, "[]"]), /session not found/);
          assertRaises(await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [MISSING, 1, null]), /player not found/);
          assertRaises(await rpc("anon", "increment_player_buy_in(uuid,text)", [MISSING, null]), /player not found/);
        });
        assert.equal((await rpc("anon", "verify_session_pin(uuid,text)", [MISSING, null])).rows[0].verify_session_pin, false);
        assert.equal((await rpc("anon", "verify_session_pin(uuid,text)", [MISSING, "1234"])).rows[0].verify_session_pin, false);
        assert.equal((await rpc("anon", "session_has_pin(uuid)", [MISSING])).rows[0].session_has_pin, false);
      });

      test("a player from another session is never touched, even with a valid PIN for the named session", async () => {
        await seed();
        await unchanged("wrong-session player", async () => {
          // valid PIN for S_A, but the player belongs to S_B
          assert.ok((await rpc("anon", "delete_player_with_pin(uuid,uuid,text)", [P.chet, S_A, "1234"])).ok, "delete is an idempotent no-op");
          assertRaises(await rpc("anon", "update_player_with_pin(uuid,uuid,text,integer,numeric)", [P.chet, S_A, "1234", 9, 9]), /player not found/);
          // adjust derives the session from the player, so S_A's PIN does not authorise it
          assertRaises(await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [P.chet, 1, "1234"]), /invalid pin/);
          assertRaises(await rpc("anon", "increment_player_buy_in(uuid,text)", [P.chet, "1234"]), /invalid pin/);
          assertRaises(
            await rpc("anon", "finalize_session_with_pin(uuid,text,jsonb)", [S_A, "1234", JSON.stringify([{ id: P.chet, total_buy_ins: 1, final_chips: 500 }, { id: P.aman, total_buy_ins: 1, final_chips: 500 }])]),
            /players changed/,
          );
        });
      });

      test("invalid mutation input is refused even with the right PIN", async () => {
        await seed();
        await unchanged("bad input", async () => {
          for (const delta of [null, 101, -101, 2147483647]) {
            assertRaises(await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [P.aman, delta, "1234"]), /invalid delta/, `delta ${delta}`);
          }
          for (const name of [null, "", "   ", "x".repeat(41), "aman", " AMAN  ", "Bina"]) {
            const r = await rpc("anon", "add_player_with_pin(uuid,text,text)", [S_A, "1234", name]);
            assertRaises(r, /invalid name|duplicate name/, `name ${JSON.stringify(name)}`);
          }
          for (const [buyIns, chips] of [[0, 5], [-1, 5], [null, 5], [1, -1], [1, null], [1, 1.5], [1, 1000000000]]) {
            assertRaises(
              await rpc("anon", "update_player_with_pin(uuid,uuid,text,integer,numeric)", [P.aman, S_A, "1234", buyIns, chips]),
              /invalid buy-ins|invalid chips/,
              `legacy update ${buyIns}/${chips}`,
            );
          }
          for (const counts of [null, "{}", '"x"', "5"]) {
            assertRaises(await rpc("anon", "finalize_session_with_pin(uuid,text,jsonb)", [S_A, "1234", counts]), /invalid counts/, `counts ${counts}`);
          }
        });
      });
    });

    /* 5 ─ the authorised paths work */
    describe("5 · correct-PIN mutations, rapid buy-ins, floor, PIN-less legacy", () => {
      test("add (normalised) and delete with the correct PIN", async () => {
        await seed();
        const add = await rpc("anon", "add_player_with_pin(uuid,text,text)", [S_A, "1234", "  Cara   Lal "]);
        assert.ok(add.ok, add.message);
        assert.deepEqual(Object.keys(add.rows[0]), ["id", "name", "total_buy_ins", "final_chips", "created_at"]);
        assert.equal(add.rows[0].name, "Cara Lal");
        assert.equal(add.rows[0].total_buy_ins, 1);
        assert.equal(add.rows[0].final_chips, null);
        assert.equal((await countRows("players")), 7);

        const del = await rpc("anon", "delete_player_with_pin(uuid,uuid,text)", [add.rows[0].id, S_A, "1234"]);
        assert.ok(del.ok, del.message);
        assert.equal(await countRows("players"), 6);
        // Deleting again, or a player that is gone, is an idempotent no-op.
        assert.ok((await rpc("anon", "delete_player_with_pin(uuid,uuid,text)", [add.rows[0].id, S_A, "1234"])).ok);
      });

      test("rapid buy-in taps: 25 concurrent +1 all land (single connection) and the floor of 1 holds", async () => {
        await seed();
        await db.exec("SET ROLE anon");
        const taps = await Promise.all(
          Array.from({ length: 25 }, () => db.query("select * from public.adjust_player_buy_in($1::uuid, 1, '1234')", [P.aman])),
        );
        await db.exec("RESET ROLE");
        assert.equal(taps.length, 25);
        assert.equal((await player(P.aman)).total_buy_ins, 26);
        // returned values are consistent, strictly increasing
        const seen = taps.map((t) => t.rows[0].total_buy_ins);
        assert.deepEqual(seen, Array.from({ length: 25 }, (_, i) => i + 2));

        for (let i = 0; i < 40; i += 1) await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [P.aman, -1, "1234"]);
        assert.equal((await player(P.aman)).total_buy_ins, 1);
        const floor = await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [P.aman, -1, "1234"]);
        assert.equal(floor.rows[0].total_buy_ins, 1);
        const big = await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [P.aman, -100, "1234"]);
        assert.equal(big.rows[0].total_buy_ins, 1);

        const inc = await rpc("authenticated", "increment_player_buy_in(uuid,text)", [P.bina, "1234"]);
        assert.equal(inc.rows[0].total_buy_ins, 2);
      });

      test("PIN-less legacy session: still verifiable and editable without a PIN (intentional)", async () => {
        await seed();
        assert.equal((await rpc("anon", "session_has_pin(uuid)", [S_L])).rows[0].session_has_pin, false);
        assert.equal((await rpc("anon", "verify_session_pin(uuid,text)", [S_L, null])).rows[0].verify_session_pin, true);
        assert.equal((await rpc("anon", "verify_session_pin(uuid,text)", [S_A, "1234"])).rows[0].verify_session_pin, true);
        assert.equal((await rpc("anon", "verify_session_pin(uuid,text)", [S_A, "9999"])).rows[0].verify_session_pin, false);
        assert.equal((await rpc("anon", "verify_session_pin(uuid,text)", [S_A, null])).rows[0].verify_session_pin, false);
        assert.equal((await rpc("anon", "session_has_pin(uuid)", [S_A])).rows[0].session_has_pin, true);

        const add = await rpc("anon", "add_player_with_pin(uuid,text,text)", [S_L, null, "Gita"]);
        assert.ok(add.ok, add.message);
        assert.equal((await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [P.esha, 1, null])).rows[0].total_buy_ins, 2);
        assert.ok((await rpc("anon", "delete_player_with_pin(uuid,uuid,text)", [add.rows[0].id, S_L, null])).ok);
        const fin = await rpc("anon", "finalize_session_with_pin(uuid,text,jsonb)", [
          S_L, null, JSON.stringify([{ id: P.esha, total_buy_ins: 2, final_chips: 400 }, { id: P.farid, total_buy_ins: 1, final_chips: 200 }]),
        ]);
        assert.ok(fin.ok, fin.message);
        assert.equal(fin.rows[0].finalize_session_with_pin.status, "ended");
        // …but a PIN-less session is exactly as open as before: anyone with the id can edit it. Documented, not a regression.
      });
    });

    /* 6 ─ atomic finalisation */
    describe("6 · finalize_session_with_pin", () => {
      const fin = (session, pin, counts) => rpc("anon", "finalize_session_with_pin(uuid,text,jsonb)", [session, pin, JSON.stringify(counts)]);
      const counts = (a, b, bi = [1, 1]) => [
        { id: P.aman, total_buy_ins: bi[0], final_chips: a },
        { id: P.bina, total_buy_ins: bi[1], final_chips: b },
      ];

      test("saves every count and ends the session; returns only status + ended_at", async () => {
        await seed();
        const r = await fin(S_A, "1234", counts(700, 300));
        assert.ok(r.ok, r.message);
        const body = r.rows[0].finalize_session_with_pin;
        assert.deepEqual(Object.keys(body).sort(), ["ended_at", "status"]);
        assert.equal(body.status, "ended");
        assert.ok(body.ended_at);
        assert.doesNotMatch(JSON.stringify(body), /1234/);
        assert.equal((await player(P.aman)).final_chips, 700);
        assert.equal((await player(P.bina)).final_chips, 300);
      });

      test("retry is idempotent and ended-session corrections keep the original ended_at", async () => {
        await seed();
        const first = (await fin(S_A, "1234", counts(700, 300))).rows[0].finalize_session_with_pin;
        const retry = (await fin(S_A, "1234", counts(700, 300))).rows[0].finalize_session_with_pin;
        assert.deepEqual(retry, first);
        const corrected = await fin(S_A, "1234", counts(600, 400));
        assert.ok(corrected.ok, corrected.message);
        assert.equal(corrected.rows[0].finalize_session_with_pin.ended_at, first.ended_at);
        assert.equal((await player(P.aman)).final_chips, 600);
        // buy-ins can still be corrected on an ended session, then recounted
        await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [P.bina, 1, "1234"]);
        assertRaises(await fin(S_A, "1234", counts(600, 400)), /buy-ins changed/);
        const recount = await fin(S_A, "1234", counts(600, 900, [1, 2]));
        assert.ok(recount.ok, recount.message);
        assert.equal((await player(P.bina)).final_chips, 900);
      });

      test("a stale buy-in is retained and the stale counts are refused", async () => {
        await seed();
        await rpc("anon", "adjust_player_buy_in(uuid,integer,text)", [P.aman, 1, "1234"]); // another device adds a buy-in
        const before = await snapshot();
        assertRaises(await fin(S_A, "1234", counts(700, 300, [1, 1])), /buy-ins changed/);
        assert.equal(await snapshot(), before);
        assert.equal((await player(P.aman)).total_buy_ins, 2, "the newer buy-in survives");
        assert.equal((await owner("select status from public.sessions where id = $1", [S_A])).rows[0].status, "active");
        // After refreshing, the corrected counts save.
        assert.ok((await fin(S_A, "1234", counts(1000, 500, [2, 1]))).ok);
      });

      test("roster changes, bad totals and bad counts are refused with no partial write", async () => {
        await seed();
        const before = await snapshot();
        assertRaises(await fin(S_A, "1234", counts(700, 300).slice(0, 1)), /players changed/);
        assertRaises(await fin(S_A, "1234", [...counts(700, 300), { id: P.dev, total_buy_ins: 1, final_chips: 0 }]), /players changed/);
        assertRaises(await fin(S_A, "1234", [counts(700, 300)[0], counts(700, 300)[0]]), /players changed/);
        assertRaises(await fin(S_A, "1234", counts(700, 200)), /counts do not match bank/);
        assertRaises(await fin(S_A, "1234", counts(1100, -100)), /invalid chips/);
        assertRaises(await fin(S_A, "1234", [{ id: P.aman, total_buy_ins: 1, final_chips: null }, counts(0, 1000)[1]]), /invalid chips/);
        assert.equal(await snapshot(), before);
      });
    });
  });
}
