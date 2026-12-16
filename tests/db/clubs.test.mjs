import { PGlite } from "@electric-sql/pglite";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("private club invitations, recurrence, access and isolated standings", async () => {
  const db = new PGlite();
  const run = (s) => db.exec(s);
  const val = async (s) => Object.values((await db.query("select " + s)).rows[0])[0];
  const file = (p) => run(readFileSync(p, "utf8"));
  const uid = (n) => "00000000-0000-0000-0000-00000000000" + n;
  const login = (n) =>
    run("set role " + (n ? "authenticated" : "anon") + ";set app.user_id='" + (n ? uid(n) : "") + "'");
  try {
    await file("tests/db/base-schema.sql");
    await run(`create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.user_id',true),'')::uuid$$;
grant usage on schema auth to authenticated,anon,pb_owner;
grant references on auth.users to pb_owner;
insert into auth.users values ('${uid(1)}'),('${uid(2)}'),('${uid(3)}');
set role pb_owner`);
    for (const name of readdirSync("supabase/migrations")
      .filter((n) => n.endsWith(".sql"))
      .sort())
      await file("supabase/migrations/" + name);
    const audit = await db.query(readFileSync("supabase/pending/verify_after_apply.sql", "utf8"));
    assert.deepEqual(
      audit.rows.filter((r) => !r.ok),
      [],
    );
    for (const [i, h] of ["sam", "bob", "amy"].entries()) {
      await login(i + 1);
      await run("insert into pb_profiles(handle) values('" + h + "')");
    }
    await login(1);
    const create = () => val(`pb_club_action('create',null,'{"name":"River"}')`);
    const id = await create();
    const action = (a, d = {}) => val(`pb_club_action('${a}','${id}','${JSON.stringify(d)}')`);
    const details = () => val(`pb_club_details('${id}')`);
    const link = (action, token = null) =>
      val(`pb_invite_link('${action}','${id}',${token ? "'" + token + "'" : "null"})`);
    const first = await link("create");
    assert.deepEqual(await link("get"), first);
    await link("revoke");
    await assert.rejects(link("join", first.token), /Invite unavailable/);
    const stale = await link("create");
    await run("set role pb_owner; update private.pb_invite_links set expires=now()-interval '1 second'");
    await login(1);
    await assert.rejects(link("join", stale.token), /Invite unavailable/);
    const { token } = await link("create");
    await login(0);
    await assert.rejects(link("join", token), /permission denied/);
    await login(3);
    for (const op of ["get", "create", "revoke"]) await assert.rejects(link(op), /Owner required/);
    assert.deepEqual(await link("preview", token), { name: "River", id, host: "sam" });
    await assert.rejects(details(), /Members only/);
    await link("join", token);
    await link("join", token);
    assert.equal((await details()).members.length, 2);
    await login(1);
    await action("remove", { handle: "amy" });
    await login(3);
    await assert.rejects(link("join", token), /Invite unavailable/);
    await login(1);
    const bob = { handle: "bob" };
    await assert.rejects(action("invite", bob), /Mutual/);
    await run("insert into pb_requests values('sam','bob')");
    await login(2);
    await run("insert into pb_requests values('bob','sam')");
    await login(1);
    await action("invite", bob);
    await login(2);
    assert.equal((await val("pb_clubs_home()")).clubs[0].accepted, false);
    await assert.rejects(details(), /Members only/);
    await action("accept");
    await assert.rejects(action("schedule"), /Owner/);
    await login(1);
    await action("schedule", {
      name: "Friday",
      starts: new Date(Date.now() + 86400000).toISOString(),
      buyin: 100,
      cadence: 7,
    });
    const [e] = (await details()).series;
    const start = (h) =>
      val(
        `id from pb_start_club_game('${id}','${e.id}','${e.due}','Game',100,'1234','ABCDEFGH','["@sam","@${h}"]')`,
      );
    await assert.rejects(start("amy"), /Members only/);
    const game = await start("bob");
    await assert.rejects(start("bob"), /Schedule changed/);
    assert.equal(Date.parse((await details()).series[0].due) - Date.parse(e.due), 7 * 86400000);
    await action("cancel", { series: e.id });
    assert.equal((await details()).series.length, 0);
    await val(`id from create_session_with_players('Public',100,'1234','DEFGHIJK','["A","B"]')`);
    const join = () => val(`pb_join_table('${game}')`);
    for (const user of [0, 3]) {
      await login(user);
      assert.equal(await val("count(id)::int from sessions"), 1);
      assert.equal(await val("count(id)::int from players"), 2);
      assert.equal(await val(`verify_session_pin('${game}','1234')`), false);
      await assert.rejects(val(`finalize_session_with_pin('${game}','1234','[]')`), /session not found/);
      await assert.rejects(join(), /permission denied|session not found/);
    }
    await login(2);
    await join();
    await login(1);
    await join();
    await val(
      `finalize_session_with_pin('${game}','1234',(select jsonb_agg(jsonb_build_object('id',id,'total_buy_ins',1,'final_chips',case when name='@sam' then 200 else 0 end)) from players where session_id='${game}'))`,
    );
    assert.deepEqual((await details()).members, [
      { handle: "sam", games: 1, wins: 1 },
      { handle: "bob", games: 1, wins: 0 },
    ]);
    assert.equal((await val(`pb_club_details('${await create()}')`)).members[0].games, 0);
    await action("remove", bob);
    await login(2);
    await assert.rejects(details(), /Members only/);
    assert.equal(await val("count(id)::int from sessions"), 1);
  } finally {
    await db.close();
  }
});
