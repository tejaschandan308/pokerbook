import { PGlite } from "@electric-sql/pglite";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("private history and mutual friendship", async () => {
  const db = new PGlite();
  const uid = (n) => "00000000-0000-0000-0000-00000000000" + n;
  const login = (n) => db.exec("set app.user_id='" + uid(n) + "'");
  const board = async () => (await db.query("select * from pb_board()")).rows;
  try {
    await db.exec(readFileSync("tests/db/base-schema.sql", "utf8"));
    await db.exec(`create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select current_setting('app.user_id')::uuid$$;
      grant usage on schema auth to authenticated;
      insert into auth.users values ('${uid(1)}'),('${uid(2)}');
      insert into sessions(id,buy_in_amount,status) values ('${uid(3)}',100,'ended');
      insert into players(id,session_id,name,final_chips) values ('${uid(4)}','${uid(3)}','Sam',200);`);
    await db.exec(readFileSync("supabase/migrations/20261216125537_pokerbook_accounts.sql", "utf8"));
    await db.exec(readFileSync("supabase/migrations/20261216171702_player_profiles.sql", "utf8"));
    const cards = async () => (await db.query("select * from pb_profile_cards()")).rows;
    await db.exec("set role anon");
    await assert.rejects(cards(), /permission denied/);
    await assert.rejects(db.query("select * from pb_board()"), /permission denied/);
    await db.exec("set role authenticated");
    await login(1);
    await db.exec(`insert into pb_profiles(handle) values('sam');
      insert into pb_games(session_id,player_id) values('${uid(3)}','${uid(4)}')`);
    await db.exec(
      "update pb_profiles set display_name='Sam Lee',avatar='data:image/jpeg;base64,/9j/AA=='",
    );
    await assert.rejects(db.exec("update pb_profiles set handle='renamed'"), /permission denied/);
    await assert.rejects(
      db.exec("update pb_profiles set avatar='https://example.com/pic'"),
      /check constraint/,
    );
    await login(2);
    await db.exec(
      "insert into pb_profiles(handle) values('bob'); insert into pb_requests values('bob','sam')",
    );
    assert.equal((await board()).length, 1);
    assert.deepEqual(await cards(), []);
    await db.exec("update pb_profiles set display_name='Not Sam' where handle='sam'");
    await assert.rejects(db.exec("insert into pb_requests values('sam','bob')"), /row-level security/);
    await login(1);
    await db.exec("insert into pb_requests values('sam','bob')");
    await login(2);
    assert.equal((await board())[0].wins, 1);
    assert.deepEqual(await cards(), [
      { handle: "sam", display_name: "Sam Lee", avatar: "data:image/jpeg;base64,/9j/AA==" },
    ]);
    assert.equal((await db.query("select * from pb_games")).rows.length, 0);
    await db.exec("delete from pb_requests");
    assert.deepEqual(await cards(), []);
    assert.equal((await board()).length, 1);
  } finally {
    await db.close();
  }
});

test("reservations, host-confirmed joins and automatic results", async () => {
  const db = new PGlite();
  const sql = (file) => readFileSync(file, "utf8");
  const id = (n) => "00000000-0000-0000-0000-00000000000" + n;
  const as = (n) => db.exec("set role authenticated; set app.user_id='" + id(n) + "'");
  const value = async (query) => Object.values((await db.query(query)).rows[0])[0];
  const join = (action = "join", seat = 5) =>
    value(`select pb_join_table('${id(3)}','${action}','${id(seat)}')`);
  const host = (pin, approve) =>
    value(`select pb_host_seats('${id(3)}','${pin}','bob','${id(5)}',${approve})`);
  try {
    await db.exec(sql("tests/db/base-schema.sql"));
    await db.exec(`create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$select current_setting('app.user_id')::uuid$$;
      grant usage on schema auth to authenticated;
      insert into auth.users values ('${id(1)}'),('${id(2)}'),('${id(6)}');
      alter table sessions add column host_pin text;
      insert into sessions(id,buy_in_amount,host_pin) values ('${id(3)}',100,'2244');
      insert into players(id,session_id,name) values ('${id(4)}','${id(3)}','@Sam'),('${id(5)}','${id(3)}','Bob');`);
    await db.exec(sql("supabase/migrations/20261216125420_harden_host_rpcs.sql"));
    await db.exec(sql("supabase/migrations/20261216125537_pokerbook_accounts.sql"));
    await db.exec(sql("supabase/migrations/20261216170642_link_session_seats.sql"));
    await db.exec("set role anon");
    await assert.rejects(join(), /permission denied/);
    await as(1);
    assert.equal((await join()).state, "profile");
    await db.exec("insert into pb_profiles(handle) values('sam')");
    assert.equal((await join()).seat, id(4));
    assert.equal((await join()).seat, id(4));
    assert.equal(await value("select count(*) from pb_games"), 1);
    assert.equal(await value("select games from pb_board()"), 0);
    await as(2);
    await db.exec("insert into pb_profiles(handle) values('bob')");
    assert.equal((await join()).state, "viewer");
    await assert.rejects(join("request", 4), /Seat unavailable/);
    await assert.rejects(
      db.exec(`insert into pb_games(session_id,player_id) values('${id(3)}','${id(5)}')`),
      /permission denied/,
    );
    assert.equal((await join("request")).requested, id(5));
    assert.equal((await join("cancel")).requested, null);
    await join("request");
    await assert.rejects(host("9999", true), /invalid pin/);
    await host("2244", false);
    assert.equal((await join()).requested, null);
    await join("request");
    await as(6);
    await db.exec("insert into pb_profiles(handle) values('ann')");
    await join("request");
    await db.exec("set role anon");
    await host("2244", true);
    await as(6);
    assert.equal((await join()).requested, null);
    await assert.rejects(join("request"), /Seat unavailable/);
    await as(2);
    assert.equal((await join()).seat, id(5));
    await db.exec(`reset role; update players set final_chips=case when name='Bob' then 150 else 50 end;
      update sessions set status='ended',ended_at=now();`);
    await as(2);
    assert.equal((await join()).state, "closed");
    assert.equal(await value("select games from pb_board()"), 1);
    assert.equal(await value("select wins from pb_board()"), 1);
    await db.exec("reset role; update players set final_chips=100");
    await as(2);
    assert.equal(await value("select wins from pb_board()"), 0);
  } finally {
    await db.close();
  }
});
