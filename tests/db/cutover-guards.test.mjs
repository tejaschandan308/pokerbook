// LOCAL role tests for the cutover guards and the read-only verification.
//
// Each scenario builds its own fresh PGlite (real PostgreSQL, WebAssembly) over
// the RECONSTRUCTED base schema, applies the repo migrations and the three
// additive v3 files, injects ONE unsafe condition with synthetic data, and then
// checks two things:
//   1. the cutover refuses BEFORE commit and the rollback leaves the catalog
//      exactly as it was (policies, table/column/function ACLs, RLS flags);
//   2. after a clean cutover the same injected condition, applied afterwards,
//      can never leave verify_after_apply.sql all-green.
//
// These are conditional local reproductions. They do not show that any of the
// conditions exists in the hosted project, and they do not prove hosted
// behaviour, the Supabase API layer, or arbitrary dynamic function bodies.
//
// Run: npm run test:db

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { fuzzystrmatch } from "@electric-sql/pglite/contrib/fuzzystrmatch";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sql = (...parts) => readFileSync(join(root, ...parts), "utf8");
const CUTOVER = sql("supabase", "migrations", "20261216125518_restrict_table_access.sql");
const VERIFY = sql("supabase", "pending", "verify_after_apply.sql");

const S = "00000000-0000-4000-8000-000000000001"; // synthetic session, fake PIN 1234
const PLAYERS = JSON.stringify(["Aman", "Bina"]);

const baselines = new Map();

/** Applies a SQL file as the table/function owner, as the real migrations are. */
async function asOwner(db, text) {
  await db.exec("set role pb_owner");
  try {
    await db.exec(text);
  } finally {
    await db.exec("reset role");
  }
}

/**
 * Fresh database at "additive SQL applied, cutover not applied". The first build
 * per variant is dumped once; later builds clone it (about 20x faster).
 */
async function build({ beforeAdditive = "", extensions = {} } = {}) {
  const key = beforeAdditive;
  if (!baselines.has(key)) {
    baselines.set(
      key,
      (async () => {
        const db = new PGlite({ extensions });
        await db.exec(sql("tests", "db", "base-schema.sql"));
        for (const f of readdirSync(join(root, "supabase", "migrations")).filter(name => name < "20261216125403").sort()) {
          await asOwner(db, sql("supabase", "migrations", f));
        }
        if (beforeAdditive) await db.exec(beforeAdditive);
        for (const f of [
          "20261216125403_finalize_session_with_pin.sql",
          "20261216125420_harden_host_rpcs.sql",
          "20261216125430_create_session_with_players.sql",
        ]) {
          await asOwner(db, sql("supabase", "migrations", f));
        }
        await asOwner(
          db,
          `insert into public.sessions (id, name, buy_in_amount, host_pin, short_code)
             values ('${S}', 'Synthetic', 500, '1234', 'AaaaAaaa');
           insert into public.players (session_id, name) values ('${S}', 'Aman'), ('${S}', 'Bina');`,
        );
        const dump = await db.dumpDataDir("none");
        await db.close();
        return dump;
      })(),
    );
  }
  const loadDataDir = await baselines.get(key);
  const db = new PGlite({ loadDataDir, extensions });
  await db.waitReady;
  return db;
}

async function run(db, role, text, params = []) {
  if (role) await db.exec(`set role ${role}`);
  try {
    if (params.length) {
      const r = await db.query(text, params);
      return { ok: true, rows: r.rows };
    }
    const results = await db.exec(text);
    return { ok: true, rows: (results[results.length - 1] ?? { rows: [] }).rows };
  } catch (error) {
    await db.exec("rollback").catch(() => {});
    return { ok: false, code: error.code, message: error.message ?? String(error) };
  } finally {
    if (role) await db.exec("reset role").catch(() => {});
  }
}

/** Everything the cutover is allowed to change, as one comparable string. */
async function catalog(db) {
  const r = await db.query(`
    select jsonb_build_object(
      'policies', (select coalesce(jsonb_agg(to_jsonb(p) order by tablename, policyname), '[]')
                   from pg_policies p where schemaname = 'public'),
      'tables', (select coalesce(jsonb_agg(jsonb_build_object('t', c.relname, 'acl', c.relacl::text,
                   'rls', c.relrowsecurity, 'force', c.relforcerowsecurity) order by c.relname), '[]')
                 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','m')),
      'columns', (select coalesce(jsonb_agg(jsonb_build_object('t', c.relname, 'c', a.attname, 'acl', a.attacl::text)
                   order by c.relname, a.attname), '[]')
                  from pg_attribute a join pg_class c on c.oid = a.attrelid
                  where c.relnamespace = 'public'::regnamespace and a.attacl is not null),
      'functions', (select coalesce(jsonb_agg(jsonb_build_object('f', p.oid::regprocedure::text, 'acl', p.proacl::text,
                   'owner', p.proowner::regrole::text) order by p.oid::regprocedure::text), '[]')
                    from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace))
    ) as c`);
  return JSON.stringify(r.rows[0].c);
}

const verify = async (db) => (await run(db, null, VERIFY)).rows;
const failing = (rows) => rows.filter((r) => !r.ok).map((r) => r.check_name);

/** Cutover must be refused; the transaction rolls back and nothing changed. */
async function assertRefusedAndRolledBack(db, pattern) {
  const before = await catalog(db);
  const r = await run(db, "pb_owner", CUTOVER);
  assert.equal(r.ok, false, "cutover must be refused");
  assert.match(r.message, pattern);
  assert.match(r.message, /^(cutover blocked:|permission denied)/, "refused before commit, not by a post-condition");
  assert.equal(await catalog(db), before, "rollback left the catalog exactly as it was");
  // No partial restriction: the original exposure is still in place, in full.
  const open = await run(db, "anon", "select host_pin from public.sessions where id = $1", [S]);
  assert.ok(open.ok && open.rows[0].host_pin === "1234", "original grants intact");
  const pol = await db.query("select count(*)::int as n from pg_policies where policyname = 'Allow all'");
  assert.equal(pol.rows[0].n, 2, "original policies intact");
  const helper = await db.query("select count(*)::int as n from pg_proc where proname = 'pb_cutover_checks'");
  assert.equal(helper.rows[0].n, 0, "temporary checking function rolled back too");
}

async function cutoverOk(db) {
  const r = await run(db, "pb_owner", CUTOVER);
  assert.ok(r.ok, r.message);
}

/* ─── Defect 1: views are a PIN route the table revokes do not close ───── */

const VIEW_CASES = [
  {
    name: "ordinary view of host_pin granted to anon (the reproduced case)",
    setup: `create view public.synthetic_session_export as select id, host_pin from public.sessions;
            grant select on public.synthetic_session_export to anon;`,
    view: "synthetic_session_export",
    leak: "select host_pin from public.synthetic_session_export",
    role: "anon",
  },
  {
    name: "view granted to authenticated only",
    setup: `create view public.v_auth as select id, host_pin from public.sessions;
            grant select on public.v_auth to authenticated;`,
    view: "v_auth",
    leak: "select host_pin from public.v_auth",
    role: "authenticated",
  },
  {
    name: "view readable through PUBLIC",
    setup: `create view public.v_public as select id, host_pin from public.sessions;
            grant select on public.v_public to public;`,
    view: "v_public",
    leak: "select host_pin from public.v_public",
    role: "anon",
  },
  {
    name: "column-level grant on a view (only the host_pin column)",
    setup: `create view public.v_col as select id, host_pin from public.sessions;
            grant select (host_pin) on public.v_col to anon;`,
    view: "v_col",
    leak: "select host_pin from public.v_col",
    role: "anon",
  },
  {
    name: "access inherited through role membership",
    setup: `create role pb_member nologin;
            create view public.v_inh as select id, host_pin from public.sessions;
            grant select on public.v_inh to pb_member;
            grant pb_member to anon;`,
    view: "v_inh",
    leak: "select host_pin from public.v_inh",
    role: "anon",
  },
  {
    name: "nested view (a view over a view)",
    setup: `create view public.v_inner as select id, host_pin from public.sessions;
            create view public.v_outer as select id, host_pin from public.v_inner;
            grant select on public.v_outer to anon;`,
    view: "v_outer",
    leak: "select host_pin from public.v_outer",
    role: "anon",
  },
  {
    name: "materialized view",
    setup: `create materialized view public.mv_sessions as select id, host_pin from public.sessions;
            grant select on public.mv_sessions to anon;`,
    view: "mv_sessions",
    leak: "select host_pin from public.mv_sessions",
    role: "anon",
  },
  {
    name: "view over players only (a write path, not a PIN read)",
    setup: `create view public.v_players as select id, session_id, name, total_buy_ins from public.players;
            grant update (total_buy_ins) on public.v_players to authenticated;`,
    view: "v_players",
    leak: "update public.v_players set total_buy_ins = 99",
    role: "authenticated",
  },
  {
    name: "view-based insert/delete (auto-updatable view, no SELECT granted)",
    setup: `create view public.v_mutate as select id, session_id, name, total_buy_ins from public.players;
            grant insert, delete on public.v_mutate to anon;`,
    view: "v_mutate",
    leak: "delete from public.v_mutate",
    role: "anon",
  },
];

describe("defect 1 · views over the protected tables", () => {
  for (const c of VIEW_CASES) {
    describe(c.name, () => {
      test("the cutover is refused before commit, the whole transaction rolls back, nothing is dropped", async () => {
        const db = await build();
        await run(db, null, c.setup);
        await assertRefusedAndRolledBack(db, new RegExp(`view/materialized view[^]*${c.view}`));
        // The view is untouched and the route is still demonstrably open (no silent change).
        const still = await run(db, c.role, c.leak);
        assert.ok(still.ok, "the unreviewed view was neither dropped, altered nor revoked");
        await db.close();
      });

      test("after a clean cutover, injecting it afterwards cannot leave verification all-green", async () => {
        const db = await build();
        await cutoverOk(db);
        assert.deepEqual(failing(await verify(db)), [], "baseline: every row true");
        await run(db, null, c.setup);
        const bad = failing(await verify(db));
        assert.ok(bad.length >= 2, "summary row plus a row naming the view");
        assert.ok(bad.some((n) => n.includes(c.view)), `a row names ${c.view}: ${bad.join(" | ")}`);
        assert.ok(bad.some((n) => /no view or materialized view/.test(n)));
        if (c.leak.startsWith("select host_pin")) {
          const leaked = await run(db, c.role, c.leak);
          assert.ok(leaked.ok && leaked.rows.length > 0, "the leak is real: the PIN is readable through the view");
        }
        await db.close();
      });

      test("once the owner removes the access, the cutover succeeds and the view still exists", async () => {
        const db = await build();
        await run(db, null, c.setup);
        // The reviewer's decision, not the script's: revoke from API roles and PUBLIC.
        await run(db, null, `revoke all on public.${c.view} from public, anon, authenticated;
                             ${c.setup.includes("pb_member") ? "revoke pb_member from anon;" : ""}`);
        await cutoverOk(db);
        assert.deepEqual(failing(await verify(db)), []);
        const v = await db.query("select count(*)::int as n from pg_class where relname = $1", [c.view]);
        assert.equal(v.rows[0].n, 1);
        await db.close();
      });
    });
  }

  test("a view with no API access, and one over an unrelated table, do not block the cutover", async () => {
    const db = await build();
    await run(db, null, `create view public.v_private_only as select id, host_pin from public.sessions;
                         create table public.unrelated (id int);
                         create view public.v_unrelated as select id from public.unrelated;
                         grant select on public.v_unrelated to anon;`);
    await cutoverOk(db);
    assert.deepEqual(failing(await verify(db)), []);
    assert.equal((await run(db, "anon", "select count(*)::int as n from public.v_private_only")).ok, false);
    await db.close();
  });
});

/* ─── Defect 2: incomplete owner guards ─────────────────────────────────── */

describe("defect 2 · function owners", () => {
  test("case A: an unchecked RPC (verify_session_pin) owned by a role that can only SELECT sessions", async () => {
    const setup = `create role pb_reader nologin;
      grant usage on schema public to pb_reader;
      grant select on public.sessions to pb_reader;
      alter function public.verify_session_pin(uuid, text) owner to pb_reader;`;
    // Refused before commit.
    const db = await build();
    await run(db, null, "grant create on schema public to pb_reader");
    await run(db, null, setup);
    await assertRefusedAndRolledBack(db, /verify_session_pin\(uuid, text\) is owned by pb_reader, not by the table owner pb_owner/);
    await db.close();

    // The consequence, shown on a database that did get cut over: false for the correct PIN.
    const db2 = await build();
    await cutoverOk(db2);
    await run(db2, null, "grant create on schema public to pb_reader");
    await run(db2, null, setup);
    const call = await run(db2, "anon", "select public.verify_session_pin($1::uuid, '1234') as ok", [S]);
    assert.ok(call.ok, call.message);
    assert.equal(call.rows[0].ok, false, "the correct synthetic PIN is rejected: the RPC is broken");
    const bad = failing(await verify(db2));
    assert.ok(bad.some((n) => n.includes("RPC owner is the table owner") && n.includes("verify_session_pin")), bad.join(" | "));
    await db2.close();
  });

  test("case B: create_session_with_players owned by a BYPASSRLS role without table or helper access", async () => {
    const setup = `create role pb_bypass nologin bypassrls;
      grant usage on schema public to pb_bypass;
      alter function public.create_session_with_players(text, integer, text, text, jsonb) owner to pb_bypass;`;
    const db = await build();
    await run(db, null, "grant create on schema public to pb_bypass");
    await run(db, null, setup);
    await assertRefusedAndRolledBack(db, /create_session_with_players\([^)]*\) is owned by pb_bypass, not by the table owner pb_owner/);
    await db.close();

    const db2 = await build();
    await cutoverOk(db2);
    await run(db2, null, "grant create on schema public to pb_bypass");
    await run(db2, null, setup);
    const call = await run(db2, "anon", "select * from public.create_session_with_players('Synthetic', 100, '4321', 'ZzzzZzzz', $1::jsonb)", [PLAYERS]);
    assert.equal(call.ok, false);
    assert.equal(call.code, "42501", "BYPASSRLS is not a privilege: permission denied");
    const bad = failing(await verify(db2));
    assert.ok(bad.some((n) => n.includes("RPC owner is the table owner") && n.includes("create_session_with_players")), bad.join(" | "));
    await db2.close();
  });

  test("every one of the ten RPCs is owner-checked, for each caller role, not just four", async () => {
    const sigs = [
      "session_has_pin(uuid)",
      "verify_session_pin(uuid, text)",
      "add_player_with_pin(uuid, text, text)",
      "adjust_player_buy_in(uuid, integer, text)",
      "increment_player_buy_in(uuid, text)",
      "delete_player_with_pin(uuid, uuid, text)",
      "update_player_with_pin(uuid, uuid, text, integer, numeric)",
      "end_session_with_pin(uuid, text)",
      "finalize_session_with_pin(uuid, text, jsonb)",
      "create_session_with_players(text, integer, text, text, jsonb)",
    ];
    for (const sig of sigs) {
      const db = await build();
      await run(db, null, `create role pb_other nologin;
        grant create on schema public to pb_other;
        alter function public.${sig} owner to pb_other;`);
      await assertRefusedAndRolledBack(db, new RegExp(`public\\.${sig.split("(")[0]}.* is owned by pb_other`));
      await db.close();
    }
  });

  test("a private helper with a different owner is refused", async () => {
    const db = await build();
    await run(db, null, `create role pb_other nologin;
      grant create on schema private to pb_other;
      alter function private.assert_host(uuid, text, boolean) owner to pb_other;`);
    await assertRefusedAndRolledBack(db, /private\.assert_host.* is owned by pb_other/);
    await db.close();
  });

  test("the shared owner losing a privilege its bodies need is refused (and flagged by verification)", async () => {
    for (const [label, revoke, pattern] of [
      ["table privilege", "revoke delete on public.players from pb_owner", /lacks DELETE on public\.players/],
      ["table privilege (sessions)", "revoke update on public.sessions from pb_owner", /lacks UPDATE on public\.sessions/],
      ["private schema access", "revoke usage on schema private from pb_owner", /lacks USAGE on schema private|permission denied for schema private/],
      ["helper EXECUTE", "revoke execute on function private.normalize_name(text) from pb_owner", /cannot execute private\.normalize_name/],
    ]) {
      const db = await build();
      await run(db, null, revoke);
      await assertRefusedAndRolledBack(db, pattern);
      // Same condition after a clean cutover: verification is not all-green.
      const db2 = await build();
      await cutoverOk(db2);
      await run(db2, null, revoke);
      assert.ok(failing(await verify(db2)).some((n) => n.includes("can still operate")), label);
      await db.close();
      await db2.close();
    }
  });

  test("FORCE ROW LEVEL SECURITY and split table owners are refused", async () => {
    const db = await build();
    await run(db, null, "alter table public.players force row level security");
    await assertRefusedAndRolledBack(db, /FORCE ROW LEVEL SECURITY/);
    await db.close();

    const db2 = await build();
    await run(db2, null, "create role pb_other nologin; alter table public.players owner to pb_other");
    await assertRefusedAndRolledBack(db2, /sessions is owned by pb_owner but players by pb_other/);
    await db2.close();
  });

  test("an RPC without EXECUTE for authenticated, or granted to PUBLIC, is refused", async () => {
    const db = await build();
    await run(db, null, "revoke execute on function public.session_has_pin(uuid) from authenticated");
    await assertRefusedAndRolledBack(db, /authenticated cannot execute public\.session_has_pin/);
    await db.close();

    const db2 = await build();
    await run(db2, null, "grant execute on function public.end_session_with_pin(uuid, text) to public");
    await assertRefusedAndRolledBack(db2, /end_session_with_pin.* is executable by PUBLIC/);
    await db2.close();
  });
});

/* ─── Unreviewed callable functions: a pre-commit decision ───────────────── */

describe("unreviewed callable functions", () => {
  test("an unexpected public function callable by anon blocks the cutover and is not revoked", async () => {
    const db = await build();
    await run(db, "pb_owner", "create function public.synthetic_helper() returns int language sql as 'select 1'");
    await assertRefusedAndRolledBack(db, /unreviewed public function\(s\) callable by anon\/authenticated: (public.)?synthetic_helper\(\)/);
    assert.ok((await run(db, "anon", "select public.synthetic_helper()")).ok, "left callable: nothing revoked on it");
    // After a clean cutover the same function shows as a red row for either role.
    const db2 = await build();
    await cutoverOk(db2);
    await run(db2, "pb_owner", "create function public.synthetic_helper() returns int language sql as 'select 1'");
    assert.ok(failing(await verify(db2)).some((n) => n.includes("synthetic_helper")));
    await db.close();
    await db2.close();
  });

  test("callable by authenticated only is caught too", async () => {
    const db = await build();
    await run(db, "pb_owner", `create function public.auth_only() returns int language sql as 'select 1';
      revoke execute on function public.auth_only() from public, anon;
      grant execute on function public.auth_only() to authenticated;`);
    await assertRefusedAndRolledBack(db, /(public\.)?auth_only\(\)/);
    await db.close();
  });

  test("an unrelated function in private callable by an API role is refused, not revoked", async () => {
    const db = await build();
    await run(db, null, `create function private.unrelated() returns int language sql as 'select 1';
      grant usage on schema private to anon;
      grant execute on function private.unrelated() to anon;`);
    await assertRefusedAndRolledBack(db, /schema private callable by anon\/authenticated: private\.unrelated\(\)/);
    assert.ok((await run(db, "anon", "select private.unrelated()")).ok, "untouched");
    await db.close();
  });

  test("extension functions in public are not refused and not revoked", async () => {
    const db = await build({ extensions: { fuzzystrmatch } });
    await run(db, null, "create extension fuzzystrmatch with schema public");
    const callable = await run(db, "anon", "select public.levenshtein('a', 'b') as d");
    assert.ok(callable.ok && callable.rows[0].d === 1, "extension function is callable by anon before and after");
    await cutoverOk(db);
    assert.deepEqual(failing(await verify(db)), []);
    assert.ok((await run(db, "anon", "select public.levenshtein('a', 'b')")).ok);
    await db.close();
  });
});

/* ─── Private-helper ACL reset against inherited/global default grants ──── */

describe("private helper ACL reset", () => {
  const globalDefaults = `alter default privileges for role pb_owner grant execute on functions to anon, authenticated;`;

  test("a global default privilege (not schema-scoped) does reach new private functions", async () => {
    // Negative control for the premise: with such a default, a PUBLIC-only
    // revoke would leave direct anon/authenticated grants on the helpers.
    const db = new PGlite();
    await db.exec(sql("tests", "db", "base-schema.sql"));
    await db.exec(globalDefaults);
    await db.exec("create schema private authorization pb_owner; set role pb_owner; create function private.probe() returns int language sql as 'select 1'; revoke all on function private.probe() from public; reset role;");
    const r = await db.query("select has_function_privilege('anon', 'private.probe()', 'execute') as x");
    assert.equal(r.rows[0].x, true);
    await db.close();
  });

  test("the additive file closes the helpers even under a global default grant", async () => {
    const db = await build({ beforeAdditive: globalDefaults });
    for (const role of ["anon", "authenticated"]) {
      for (const fn of ["private.normalize_name(text)", "private.assert_host(uuid, text, boolean)"]) {
        const r = await db.query("select has_function_privilege($1, $2, 'execute') as x", [role, fn]);
        assert.equal(r.rows[0].x, false, `${role} on ${fn}`);
      }
    }
    await db.close();
  });

  test("a stray direct grant on a helper is reset by the cutover (not refused), verification is green", async () => {
    const db = await build();
    await run(db, null, `grant usage on schema private to anon, authenticated;
      grant execute on function private.assert_host(uuid, text, boolean) to anon, authenticated;
      grant execute on function private.normalize_name(text) to authenticated;`);
    const open = await run(db, "anon", "select private.assert_host($1::uuid, '1234')", [S]);
    assert.ok(open.ok, "premise: callable by anon before the cutover");
    assert.ok(failing(await verify(db)).some((n) => n.includes("private functions not executable")));
    await cutoverOk(db);
    assert.deepEqual(failing(await verify(db)), []);
    for (const role of ["anon", "authenticated"]) {
      const denied = await run(db, role, "select private.assert_host($1::uuid, '1234')", [S]);
      assert.equal(denied.code, "42501");
    }
    await db.close();
  });
});

/* ─── Intended safe schema: success, idempotence, behaviour ──────────────── */

describe("safe schema still cuts over cleanly", () => {
  test("cutover succeeds twice, verification is all-green, reads/PIN/creation/finalisation work", async () => {
    const db = await build();
    await cutoverOk(db);
    await cutoverOk(db);
    const rows = await verify(db);
    assert.ok(rows.length >= 55, `rows: ${rows.length}`);
    assert.deepEqual(failing(rows), []);

    assert.equal((await run(db, "anon", "select host_pin from public.sessions")).ok, false);
    assert.equal((await run(db, "anon", "update public.players set name = 'x'")).code, "42501");
    const read = await run(db, "anon", "select id, name, status from public.sessions where id = $1", [S]);
    assert.ok(read.ok && read.rows.length === 1);
    const pin = await run(db, "authenticated", "select public.verify_session_pin($1::uuid, '1234') as ok", [S]);
    assert.equal(pin.rows[0].ok, true);
    const wrong = await run(db, "anon", "select public.verify_session_pin($1::uuid, '0000') as ok", [S]);
    assert.equal(wrong.rows[0].ok, false);
    const created = await run(db, "anon", "select * from public.create_session_with_players('Synthetic 2', 100, '4321', 'ZzzzZzzz', $1::jsonb)", [PLAYERS]);
    assert.ok(created.ok, created.message);
    const ids = await db.query("select id, total_buy_ins from public.players where session_id = $1 order by created_at", [S]);
    const counts = JSON.stringify(ids.rows.map((p) => ({ id: p.id, total_buy_ins: p.total_buy_ins, final_chips: 500 })));
    const fin = await run(db, "anon", "select * from public.finalize_session_with_pin($1::uuid, '1234', $2::jsonb)", [S, counts]);
    assert.ok(fin.ok, fin.message);
    assert.equal(fin.rows[0].finalize_session_with_pin.status, "ended");
    await db.close();
  });
});
