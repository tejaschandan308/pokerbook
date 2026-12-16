"use client";

import type { FormEvent } from "react";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { formatCurrency } from "@/lib/format";
import { storePin } from "@/lib/pin-auth";
import { generateSessionCode } from "@/lib/session-links";
import { createSession } from "@/lib/create-session";
import { NAME_PROBLEM_MESSAGES, validatePlayerNames, type NameProblem } from "@/lib/player-names";

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 10;
const MAX_SESSION_NAME_LENGTH = 80;
const MAX_PLAYER_NAME_LENGTH = 40;

type FormErrors = {
  buyInAmount?: string;
  pin?: string;
  players?: string;
  playerRows?: (NameProblem | null)[];
  submit?: string;
};

type CreatedSession = {
  id: string;
  pin: string;
};

/* ─── Shared style constants ─────────────────────────────────────────────── */

const labelStyle = "font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--ink-mute)]";

const inputStyle =
  "h-12 w-full border border-[var(--rule)] bg-[var(--bg-elev)] px-3 text-base text-[var(--ink)] outline-none transition placeholder:text-[var(--ink-mute)]/60 focus:border-[var(--ink)]";

const errorStyle = "mt-2 text-sm text-[var(--terra)]";

/* ─── Component ──────────────────────────────────────────────────────────── */

export function NewSessionForm() {
  const router = useRouter();
  const [buyInAmount, setBuyInAmount] = useState("500");
  const [sessionName, setSessionName] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [pin, setPin] = useState("");
  const [players, setPlayers] = useState(["", ""]);
  const [errors, setErrors] = useState<FormErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdSession, setCreatedSession] = useState<CreatedSession | null>(null);

  const [mySeat, setMySeat] = useState("");
  useEffect(() => {
    const db = supabase;
    if (!db) return;
    let active = true;
    async function load() {
      const { data } = await db!.auth.getSession();
      if (!data.session || !active) return;
      const { data: profile } = await db!.from("pb_profiles").select("handle").maybeSingle();
      if (active && profile) setMySeat("@" + profile.handle);
    }
    void load();
    return () => {
      active = false;
    };
  }, []);
  const canAddPlayer = players.length < MAX_PLAYERS;

  const filledPlayerCount = useMemo(() => players.filter((player) => player.trim()).length, [players]);

  function clearPlayerErrors() {
    if (errors.playerRows || errors.players) {
      setErrors((e) => ({ ...e, players: undefined, playerRows: undefined }));
    }
  }

  function updatePlayerName(index: number, value: string) {
    setPlayers((currentPlayers) =>
      currentPlayers.map((player, playerIndex) => (playerIndex === index ? value : player)),
    );
    clearPlayerErrors();
  }

  function addPlayer() {
    if (!canAddPlayer) {
      return;
    }

    setPlayers((currentPlayers) => [...currentPlayers, ""]);
  }

  function removePlayer(index: number) {
    if (players.length <= MIN_PLAYERS) {
      return;
    }

    setPlayers((currentPlayers) => currentPlayers.filter((_, playerIndex) => playerIndex !== index));
    clearPlayerErrors();
  }

  function updatePin(value: string) {
    const digits = value.replace(/\D/g, "").slice(0, 4);
    setPin(digits);
    if (errors.pin) {
      setErrors((e) => ({ ...e, pin: undefined }));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isSubmitting) {
      return;
    }

    setErrors({});

    const parsedBuyIn = Number(buyInAmount);
    const roster = validatePlayerNames(players);
    const trimmedPlayers = roster.normalized;
    const nextErrors: FormErrors = {};

    if (!Number.isInteger(parsedBuyIn) || parsedBuyIn <= 0) {
      nextErrors.buyInAmount = "buy-in has to be a whole number above ₹0.";
    }

    if (pin.length !== 4) {
      nextErrors.pin = "PIN must be exactly 4 digits.";
    }

    if (trimmedPlayers.length < MIN_PLAYERS) {
      nextErrors.players = "needs at least 2 players.";
    } else if (!roster.isValid) {
      nextErrors.playerRows = roster.problems;
      nextErrors.players = roster.problems.includes("duplicate")
        ? "each player needs a different name."
        : "every player needs a name.";
    }

    if (!supabase) {
      if (process.env.NODE_ENV !== "production") {
        console.warn("[pokerbook] Supabase env vars are not set; see README.");
      }
      nextErrors.submit = "Pokerbook can't reach its database right now. Try again in a minute.";
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      const firstBadRow = nextErrors.playerRows?.findIndex((problem) => problem !== null) ?? -1;
      if (nextErrors.buyInAmount) document.getElementById("buy-in-amount")?.focus();
      else if (nextErrors.pin) document.getElementById("host-pin")?.focus();
      else if (firstBadRow >= 0) document.getElementById(`player-name-${firstBadRow}`)?.focus();
      return;
    }

    setIsSubmitting(true);

    // One server call creates the session and the whole roster in a single
    // transaction, so a failure can't leave a half-built table behind.
    const client = supabase!;
    let created: Awaited<ReturnType<typeof createSession>>;
    try {
      created = await createSession(
        { name: sessionName, buyInAmount: parsedBuyIn, pin, players: trimmedPlayers },
        (args) => client.rpc("create_session_with_players", args).single(),
        generateSessionCode,
      );
    } catch {
      created = { ok: false, reason: "failed" };
    }

    if (!created.ok) {
      if (created.reason === "unavailable" && process.env.NODE_ENV !== "production") {
        console.warn(
          "[pokerbook] create_session_with_players is not installed, so sessions can't be created. See supabase/pending/README.md.",
        );
      }
      setErrors({
        submit: "Couldn't create the session. Check your connection and try again.",
      });
      setIsSubmitting(false);
      return;
    }

    setCreatedSession({ id: created.id, pin });
  }

  /* ── Session created — PIN reveal ── */
  if (createdSession) {
    return (
      <div className="sheet pinReceipt" role="status">
        <p className={labelStyle} style={{ color: "var(--felt)" }}>
          Session created
        </p>

        <h2
          style={{
            fontFamily: "var(--font-geist-sans)",
            fontSize: 28,
            fontWeight: 650,
            color: "var(--ink)",
            marginTop: 16,
            letterSpacing: "-0.01em",
          }}
        >
          Your host PIN
        </h2>

        <div className="mt-5 flex items-center justify-center border border-[var(--rule)] bg-[var(--bg-card)] py-7">
          <span
            className="tnum"
            style={{
              fontFamily: "var(--font-jetbrains-mono), ui-monospace, monospace",
              fontSize: 48,
              fontWeight: 500,
              letterSpacing: "0.4em",
              color: "var(--ink)",
            }}
          >
            {createdSession.pin}
          </span>
        </div>

        <p className="mt-4 text-sm leading-6" style={{ color: "var(--ink-soft)" }}>
          Share this PIN with anyone you want to give edit access. Anyone without the PIN can view but
          not edit.
        </p>

        <button
          type="button"
          onClick={() => {
            storePin(createdSession.id, createdSession.pin);
            router.push(`/session/${createdSession.id}`);
          }}
          className="btn-primary startTable mt-6 w-full justify-center"
        >
          Open session
        </button>
      </div>
    );
  }

  /* ── New session form ── */
  return (
    <form onSubmit={handleSubmit} noValidate className="min-w-0">
      <header className="pageBand">
        <div>
          <small>Host a game</small>
          <h1>New session</h1>
          <p>Everyone starts with one buy-in. You can add players during the game.</p>
        </div>
        <div className="openingBank">
          <small>Starting bank</small>
          <strong>
            {Number.isSafeInteger(Number(buyInAmount)) && Number(buyInAmount) > 0
              ? formatCurrency(filledPlayerCount * Number(buyInAmount))
              : "—"}
          </strong>
          <span>
            {filledPlayerCount} of {MAX_PLAYERS} seats filled
          </span>
        </div>
      </header>
      <div className="setupGrid">
        <section className="sheet space-y-5">
          <h2>Table details</h2>

          {/* Buy-in amount */}
          <div>
            <label htmlFor="buy-in-amount" className={labelStyle}>
              Buy-in amount
            </label>
            <div
              className={`mt-2 flex h-12 items-center border bg-[var(--bg-elev)] px-3 focus-within:border-[var(--ink)] transition ${errors.buyInAmount ? "border-[var(--terra)]" : "border-[var(--rule)]"}`}
            >
              <span
                aria-hidden="true"
                className="pr-2 font-mono text-sm"
                style={{ color: "var(--ink-mute)" }}
              >
                {"₹"}
              </span>
              <input
                id="buy-in-amount"
                name="buy-in-amount"
                inputMode="numeric"
                min="1"
                step="1"
                type="number"
                value={buyInAmount}
                onChange={(event) => {
                  setBuyInAmount(event.target.value);
                  if (errors.buyInAmount) {
                    setErrors((e) => ({ ...e, buyInAmount: undefined }));
                  }
                }}
                aria-invalid={errors.buyInAmount ? true : undefined}
                aria-describedby={errors.buyInAmount ? "buy-in-error" : undefined}
                className="no-spin h-full w-full bg-transparent text-base text-[var(--ink)] outline-none placeholder:text-[var(--ink-mute)]/60"
              />
            </div>
            <div className="amountChoices">
              {[100, 500, 1000, 2000].map((value) => (
                <button
                  type="button"
                  className="outlineBtn grow !p-2 aria-pressed:bg-emerald-100"
                  key={value}
                  aria-pressed={buyInAmount === String(value)}
                  onClick={() => {
                    setBuyInAmount(String(value));
                    setErrors((e) => ({ ...e, buyInAmount: undefined }));
                  }}
                >
                  ₹{value}
                </button>
              ))}
            </div>
            {errors.buyInAmount ? (
              <p id="buy-in-error" className={errorStyle}>
                {errors.buyInAmount}
              </p>
            ) : null}
          </div>

          {/* Session name */}
          <div>
            <label htmlFor="session-name" className={labelStyle}>
              Session name (optional)
            </label>
            <input
              id="session-name"
              name="session-name"
              type="text"
              autoComplete="off"
              value={sessionName}
              maxLength={MAX_SESSION_NAME_LENGTH}
              onChange={(event) => setSessionName(event.target.value)}
              placeholder="Saturday at Aman's"
              className={`mt-2 ${inputStyle}`}
            />
          </div>

          {/* Host PIN */}
          <div>
            <label htmlFor="host-pin" className={labelStyle}>
              Host PIN
            </label>
            <div className="relative">
              <input
                id="host-pin"
                name="host-pin"
                type={showPin ? "text" : "password"}
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                pattern="[0-9]*"
                value={pin}
                onChange={(event) => updatePin(event.target.value)}
                aria-invalid={errors.pin ? true : undefined}
                aria-describedby={errors.pin ? "host-pin-hint host-pin-error" : "host-pin-hint"}
                placeholder="4-digit PIN"
                className={`mt-2 tracking-[0.2em] placeholder:tracking-normal ${inputStyle} ${errors.pin ? "border-[var(--terra)]" : ""}`}
              />
              <button
                type="button"
                className="reveal"
                aria-pressed={showPin}
                onClick={() => setShowPin(!showPin)}
              >
                {showPin ? "Hide" : "Show"}
              </button>
            </div>
            <p id="host-pin-hint" className={`mt-1.5 leading-5 ${labelStyle}`}>
              Only share the PIN with people who can edit the table. Everyone else can follow along with
              the link.
            </p>
            {errors.pin ? (
              <p id="host-pin-error" className={errorStyle}>
                {errors.pin}
              </p>
            ) : null}
          </div>
        </section>
        <section className="sheet roster">
          <div className="flex items-center justify-between gap-3">
            <h2 id="players-label">Players</h2>
            <span className={`${labelStyle} tnum`}>
              {filledPlayerCount}/{players.length} named
            </span>
          </div>

          <p className="mt-2">
            Use @handles for automatic tracking when players join. For plain names, confirm seat requests
            during the game.
          </p>
          {mySeat &&
            filledPlayerCount < MAX_PLAYERS &&
            !players.some((p) => p.trim().toLowerCase() === mySeat) && (
              <button
                className="outlineBtn mt-3"
                type="button"
                onClick={() => {
                  const empty = players.findIndex((p) => !p.trim());
                  if (empty >= 0) updatePlayerName(empty, mySeat);
                  else {
                    setPlayers([...players, mySeat]);
                    clearPlayerErrors();
                  }
                }}
              >
                Seat me as {mySeat}
              </button>
            )}
          <div className="mt-3 space-y-3" role="group" aria-labelledby="players-label">
            {players.map((player, index) => {
              const rowProblem = errors.playerRows?.[index] ?? null;
              return (
                <div key={index}>
                  <div className="flex items-center gap-2">
                    <span className="seatNumber" aria-hidden="true">
                      {index + 1}
                    </span>
                    <input
                      id={`player-name-${index}`}
                      aria-label={`player ${index + 1} name`}
                      aria-invalid={rowProblem ? true : undefined}
                      aria-describedby={rowProblem ? `player-name-error-${index}` : undefined}
                      type="text"
                      autoComplete="off"
                      maxLength={MAX_PLAYER_NAME_LENGTH}
                      value={player}
                      onChange={(event) => updatePlayerName(index, event.target.value)}
                      placeholder={`Player ${index + 1} or @handle`}
                      className={`min-w-0 flex-1 ${inputStyle} ${rowProblem ? "border-[var(--terra)]" : ""}`}
                    />
                    <button
                      type="button"
                      onClick={() => removePlayer(index)}
                      disabled={players.length <= MIN_PLAYERS}
                      aria-label={`remove player ${index + 1}`}
                      className="flex h-12 w-11 shrink-0 items-center justify-center text-[var(--ink-mute)] transition enabled:hover:text-[var(--terra)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 10 10"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M1 1L9 9M9 1L1 9" />
                      </svg>
                    </button>
                  </div>
                  {rowProblem ? (
                    <p id={`player-name-error-${index}`} className="mt-1.5 text-sm text-[var(--terra)]">
                      {NAME_PROBLEM_MESSAGES[rowProblem]}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>

          {errors.players ? (
            <p role="alert" className={errorStyle}>
              {errors.players}
            </p>
          ) : null}

          <button
            type="button"
            onClick={addPlayer}
            disabled={!canAddPlayer}
            className="mt-4 h-12 w-full border border-[var(--felt)] px-4 font-mono text-xs uppercase tracking-[0.12em] text-[var(--felt)] transition enabled:hover:bg-[var(--felt)] enabled:hover:text-[var(--bg)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {canAddPlayer ? "Add player" : `${MAX_PLAYERS} players max.`}
          </button>
        </section>
      </div>

      {errors.submit ? (
        <p role="alert" className={errorStyle} style={{ marginTop: 20 }}>
          {errors.submit}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={isSubmitting}
        className="btn-primary mt-6 w-full justify-center disabled:cursor-wait disabled:opacity-60"
      >
        {isSubmitting ? "starting..." : "Start session"}
      </button>
    </form>
  );
}
