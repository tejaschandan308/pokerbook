"use client";

import { TableMembership } from "@/components/table-membership";
import { PlayerAvatar } from "@/components/ui/avatar";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { supabase } from "@/lib/supabase";
import { buildSessionUrl } from "@/lib/session-links";
import { formatCurrency, plural } from "@/lib/format";
import { findNameProblem, NAME_PROBLEM_MESSAGES, normalizePlayerName } from "@/lib/player-names";
import { isInvalidPinError } from "@/lib/host-access";
import { copyText } from "@/lib/share";
import { useLiveSession, type LivePlayer, type SyncState } from "@/hooks/use-live-session";
import { useHostAccess, viewOnlyMessage } from "@/hooks/use-host-access";
import { AppHeader } from "@/components/ui/app-header";
import { CopyFallback } from "@/components/ui/copy-fallback";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { PageMessage } from "@/components/ui/page-message";
import { PinDialog } from "@/components/ui/pin-dialog";
import { MONO, alertBox, actionButton, monoLabel } from "@/components/ui/styles";

const MAX_PLAYERS = 10;

function omit<T>(record: Record<string, T>, key: string) {
  const next = { ...record };
  delete next[key];
  return next;
}
const PIN_REJECTED = "Your host PIN no longer works. Unlock again to keep editing.";

/* ─── Animation constants ────────────────────────────────────────────────── */

const ease = [0.2, 0.7, 0.2, 1] as const;

const cardVariants = {
  hidden: { opacity: 0, y: 16, scale: 0.97 },
  show: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.4, ease } },
  exit: { opacity: 0, scale: 0.93, transition: { duration: 0.2 } },
};

/* ─── Sync label ─────────────────────────────────────────────────────────── */

function syncLabel(sync: SyncState) {
  switch (sync) {
    case "live":
      return { text: "live", color: "var(--felt)" };
    case "offline":
      return { text: "offline · showing last update", color: "var(--terra)" };
    case "fallback":
      return { text: "auto-refreshing", color: "var(--ink-soft)" };
    default:
      return { text: "connecting", color: "var(--ink-mute)" };
  }
}

/* ─── Player card ────────────────────────────────────────────────────────── */

function PlayerCard({
  player,
  buyInAmount,
  isHost,
  pendingDelta,
  error,
  onAdjust,
  onRemove,
}: {
  player: LivePlayer;
  buyInAmount: number;
  isHost: boolean;
  pendingDelta: 1 | -1 | null;
  error: string | null;
  onAdjust: (delta: 1 | -1) => void;
  onRemove: () => void;
}) {
  const errorId = useId();
  const canSubtract = player.total_buy_ins > 1;
  const isPending = pendingDelta !== null;

  return (
    <article
      aria-label={player.name + ", " + plural(player.total_buy_ins, "buy-in")}
      className="ledgerSeat"
      aria-busy={isPending || undefined}
    >
      <PlayerAvatar name={player.name} />
      <div className="ledgerSeatName">
        <strong>{player.name}</strong>
        <span>In for {formatCurrency(player.total_buy_ins * buyInAmount)}</span>
      </div>
      <div className="ledgerSeatCount">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span key={player.total_buy_ins} className="tnum"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18 }}>
            {player.total_buy_ins}
          </motion.span>
        </AnimatePresence>
        <small>buy-ins</small>
      </div>
      {isHost ? (
        <div className="ledgerSeatActions">
          <button type="button" className="ledgerSub" onClick={() => onAdjust(-1)}
            disabled={isPending || !canSubtract} aria-label={"Subtract one buy-in from " + player.name}
            aria-describedby={error ? errorId : undefined} title={canSubtract ? undefined : "Minimum is one buy-in"}>
            {pendingDelta === -1 ? "…" : "−"}
          </button>
          <button type="button" className="ledgerSub" onClick={onRemove} disabled={isPending}
            aria-label={"Remove " + player.name}>×</button>
          <button type="button" className="ledgerBuy" onClick={() => onAdjust(1)} disabled={isPending}
            aria-label={"Add one buy-in for " + player.name} aria-describedby={error ? errorId : undefined}>
            {pendingDelta === 1 ? "Adding…" : "+1 buy-in"}
          </button>
        </div>
      ) : null}
      {error ? <p id={errorId} role="alert" className="ledgerError">{error}</p> : null}
    </article>
  );
}

/* ─── Main component ─────────────────────────────────────────────────────── */

export function SessionView({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const live = useLiveSession(sessionId, {
    onEnded: () => router.replace(`/session/${sessionId}/summary`),
  });
  const host = useHostAccess(sessionId);
  const { session, players, loadState, sync } = live;

  const [pending, setPending] = useState<Record<string, 1 | -1>>({});
  const pendingRef = useRef(new Set<string>());
  const [playerErrors, setPlayerErrors] = useState<Record<string, string>>({});
  const [announcement, setAnnouncement] = useState("");
  const [banner, setBanner] = useState("");

  const [showPinDialog, setShowPinDialog] = useState(false);
  const [deletePlayerId, setDeletePlayerId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [isDeletingPlayer, setIsDeletingPlayer] = useState(false);

  const [isAddFormOpen, setIsAddFormOpen] = useState(false);
  const [newPlayerName, setNewPlayerName] = useState("");
  const [addPlayerError, setAddPlayerError] = useState("");
  const [isAddingPlayer, setIsAddingPlayer] = useState(false);
  const addInputId = useId();
  const addErrorId = useId();

  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  const totalBuyIns = useMemo(() => players.reduce((sum, p) => sum + p.total_buy_ins, 0), [players]);
  const tableBank = session ? totalBuyIns * session.buy_in_amount : 0;
  const shareUrl =
    session && typeof window !== "undefined"
      ? buildSessionUrl({ origin: window.location.origin, sessionId, shortCode: session.short_code })
      : "";
  const deletePlayerName = players.find((p) => p.id === deletePlayerId)?.name;
  const isHost = host.isHost;
  const viewOnlyNote = viewOnlyMessage(host.access);

  function pinRejected() {
    host.revoke();
    setBanner(PIN_REJECTED);
  }

  async function adjustBuyIn(player: LivePlayer, delta: 1 | -1) {
    if (!supabase || pendingRef.current.has(player.id)) return;
    if (delta < 0 && player.total_buy_ins <= 1) return;

    pendingRef.current.add(player.id);
    setPending((p) => ({ ...p, [player.id]: delta }));
    setPlayerErrors((e) => omit(e, player.id));

    const { data, error } = await supabase
      .rpc("adjust_player_buy_in", { player_id: player.id, p_delta: delta, p_pin: host.pin })
      .single<LivePlayer>();

    pendingRef.current.delete(player.id);
    setPending((p) => omit(p, player.id));

    if (error || !data) {
      if (isInvalidPinError(error)) {
        pinRejected();
      } else {
        setPlayerErrors((e) => ({
          ...e,
          [player.id]: "Didn't save. Check your connection and try again.",
        }));
        setAnnouncement(`Buy-in for ${player.name} didn't save.`);
      }
      void live.refresh();
      return;
    }

    live.applyPlayer(data);
    live.notifyPeers();
    setAnnouncement(`${data.name}: ${plural(data.total_buy_ins, "buy-in")}.`);
  }

  function closeAddForm() {
    setIsAddFormOpen(false);
    setNewPlayerName("");
    setAddPlayerError("");
  }

  async function addPlayer() {
    if (!supabase || isAddingPlayer) return;
    const problem = findNameProblem(
      newPlayerName,
      players.map((p) => p.name),
    );
    if (problem) {
      setAddPlayerError(NAME_PROBLEM_MESSAGES[problem]);
      return;
    }
    const name = normalizePlayerName(newPlayerName);

    setIsAddingPlayer(true);
    setAddPlayerError("");
    const { data, error } = await supabase.rpc("add_player_with_pin", {
      p_session_id: sessionId,
      p_pin: host.pin,
      p_name: name,
    });
    setIsAddingPlayer(false);

    if (error) {
      if (isInvalidPinError(error)) {
        closeAddForm();
        pinRejected();
      } else if (/duplicate name/i.test(error.message ?? "")) {
        // Another device added the same name first; the server enforces the same rule as the form.
        setAddPlayerError(NAME_PROBLEM_MESSAGES.duplicate);
        void live.refresh();
      } else {
        setAddPlayerError("Couldn't add them. Try again.");
      }
      return;
    }

    const row = Array.isArray(data) ? (data[0] as LivePlayer | undefined) : undefined;
    if (row) live.applyPlayer(row);
    else void live.refresh();
    live.notifyPeers();
    setAnnouncement(`${name} joined the table.`);
    closeAddForm();
  }

  async function deletePlayer() {
    if (!supabase || !deletePlayerId || isDeletingPlayer) return;
    setIsDeletingPlayer(true);
    setDeleteError("");
    const name = deletePlayerName;

    const { error } = await supabase.rpc("delete_player_with_pin", {
      p_player_id: deletePlayerId,
      p_session_id: sessionId,
      p_pin: host.pin,
    });
    setIsDeletingPlayer(false);

    if (error) {
      if (isInvalidPinError(error)) {
        setDeletePlayerId(null);
        pinRejected();
      } else {
        setDeleteError("Couldn't remove them. Try again.");
      }
      return;
    }

    live.removePlayer(deletePlayerId);
    live.notifyPeers();
    setDeletePlayerId(null);
    setAnnouncement(`${name ?? "Player"} removed.`);
  }

  async function copyLink() {
    if (!shareUrl) return;
    const outcome = await copyText(shareUrl);
    setCopyState(outcome);
    if (outcome === "copied") {
      setAnnouncement("Link copied.");
      window.setTimeout(() => setCopyState((s) => (s === "copied" ? "idle" : s)), 2000);
    }
  }

  async function unlock(pin: string) {
    const result = await host.unlock(pin);
    if (result === "ok") {
      setShowPinDialog(false);
      setBanner("");
      setAnnouncement("Edit mode unlocked.");
    }
    return result;
  }

  const sessionSync = syncLabel(sync);

  return (
    <main className="ledger ledgerLive"
      style={{
        background: "var(--bg)",
        color: "var(--ink)",
        minHeight: "100dvh",
        position: "relative",
        overflowX: "hidden",
      }}
    >
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      <PinDialog open={showPinDialog} onClose={() => setShowPinDialog(false)} onUnlock={unlock} />

      <Dialog
        open={Boolean(deletePlayerId)}
        onClose={() => {
          setDeletePlayerId(null);
          setDeleteError("");
        }}
        dismissible={!isDeletingPlayer}
        eyebrow="confirm"
        title={`Remove ${deletePlayerName ?? "player"}?`}
        description="This removes them and their buy-ins from the table bank."
      >
        {deleteError ? (
          <p role="alert" style={{ marginTop: 12, fontSize: 13, color: "var(--terra)" }}>
            {deleteError}
          </p>
        ) : null}
        <DialogActions>
          <button
            type="button"
            onClick={() => {
              setDeletePlayerId(null);
              setDeleteError("");
            }}
            disabled={isDeletingPlayer}
            style={{
              ...actionButton,
              flex: 1,
              border: "1px solid var(--rule)",
              color: "var(--ink-soft)",
            }}
            className="hover:border-[var(--terra)] hover:text-[var(--ink)] disabled:opacity-50"
          >
            Keep
          </button>
          <button
            type="button"
            onClick={deletePlayer}
            disabled={isDeletingPlayer}
            style={{
              ...actionButton,
              flex: 1,
              border: "1px solid var(--terra)",
              background: "var(--terra)",
              color: "var(--bg)",
            }}
            className="enabled:hover:bg-transparent enabled:hover:text-[var(--terra)] disabled:cursor-wait disabled:opacity-50"
          >
            {isDeletingPlayer ? "removing..." : "Remove"}
          </button>
        </DialogActions>
      </Dialog>

      <div
        style={{
          position: "relative",
          zIndex: 1,
          maxWidth: 1232,
          margin: "0 auto",
          padding: "0 16px calc(64px + env(safe-area-inset-bottom))",
        }}
        className="sm:px-10"
      >
        <AppHeader
          right={
            loadState === "ready" && !host.isChecking ? (
              <span
                style={{
                  fontFamily: MONO,
                  fontSize: 11,
                  fontWeight: 500,
                  letterSpacing: "0.16em",
                  textTransform: "uppercase",
                  color: isHost ? "var(--felt)" : "var(--ink-soft)",
                  whiteSpace: "nowrap",
                }}
              >
                {isHost ? "editing" : "view only"}
              </span>
            ) : null
          }
        />

        {loadState === "loading" && <PageMessage busy eyebrow="loading" headline="finding the table." />}
        {loadState === "missing" && (
          <PageMessage
            eyebrow="not found"
            headline="no table here."
            body="Check the link with your host. For private games, sign in and accept your club invitation."
            action={
              <Link href="/" className="btn-ghost-felt" style={{ minHeight: 44 }}>
                Go home
              </Link>
            }
          />
        )}
        {loadState === "error" && (
          <PageMessage
            eyebrow="can't connect"
            headline="couldn't load this one."
            body="Pokerbook couldn't reach the table. Check your connection and try again."
            action={
              <button
                type="button"
                onClick={() => void live.refresh()}
                className="btn-ghost-felt"
                style={{ minHeight: 44 }}
              >
                Try again
              </button>
            }
          />
        )}

        {loadState === "ready" && session ? (
          <div style={{ paddingTop: 24 }}>
            {/* ── Page header ── */}
            <header className="gameBanner liveHeader">
              <div style={{ minWidth: 0 }}>
                <p
                  style={{
                    fontFamily: MONO,
                    fontSize: 11,
                    fontWeight: 500,
                    letterSpacing: "0.16em",
                    textTransform: "uppercase",
                    color: "var(--terra)",
                  }}
                >
                  Game in progress
                </p>

                <h1>{session.name || "Poker night"}</h1>

                <p
                  style={{
                    fontFamily: MONO,
                    fontSize: 11,
                    fontWeight: 500,
                    letterSpacing: "0.16em",
                    textTransform: "uppercase",
                    marginTop: 12,
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "4px 8px",
                  }}
                >
                  <span style={{ color: sessionSync.color }}>{sessionSync.text}</span>
                  <span aria-hidden="true" style={{ color: "var(--ink-mute)" }}>
                    ·
                  </span>
                  <span style={{ color: "var(--ink-soft)" }}>{players.length} at the table</span>
                </p>

                <div className="inviteStrip">
                  <button type="button" onClick={copyLink} className="gameGold">
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 13 13"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M4.5 1H2a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V8.5" />
                      <path d="M7.5 1H12v4.5" />
                      <path d="M12 1L6 7" />
                    </svg>
                    {copyState === "copied" ? "Link copied" : "Copy invite link"}
                  </button>
                  {session.short_code && <code aria-label="Table code">{session.short_code}</code>}
                </div>
                {copyState === "failed" ? (
                  <CopyFallback
                    label="invite link"
                    text={shareUrl}
                    onDismiss={() => setCopyState("idle")}
                  />
                ) : null}
              </div>

              <div className="ledgerFelt">
                <span>Table bank</span>
                <strong className="tnum">{formatCurrency(tableBank)}</strong>
                <small>{formatCurrency(session.buy_in_amount)} per buy-in</small>
              </div>
            </header>

            <TableMembership sessionId={sessionId} players={players} pin={host.pin} />

            {/* Access state */}
            {host.isChecking ? (
              <p role="status" style={{ ...monoLabel, marginTop: 16 }}>
                checking edit access…
              </p>
            ) : null}
            {host.access.mode === "viewer" ? (
              <div
                style={{
                  marginTop: 16,
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  border: "1px solid var(--rule-strong)",
                  background: "var(--bg-card)",
                  padding: "12px 14px",
                }}
              >
                <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                  <p
                    style={{
                      ...monoLabel,
                      color: "var(--ink-soft)",
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <svg
                      width="10"
                      height="12"
                      viewBox="0 0 10 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.3"
                      aria-hidden="true"
                    >
                      <rect x="0.65" y="5.15" width="8.7" height="6.2" />
                      <path d="M2.5 5V3.5a2.5 2.5 0 0 1 5 0V5" />
                    </svg>
                    view only
                  </p>
                  <p style={{ marginTop: 4, fontSize: 14, lineHeight: 1.45, color: "var(--ink-soft)" }}>
                    {viewOnlyNote}
                  </p>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {host.access.reason === "check-failed" ? (
                    <button
                      type="button"
                      onClick={() => void host.retry()}
                      style={{
                        ...actionButton,
                        border: "1px solid var(--rule-strong)",
                        color: "var(--ink-soft)",
                      }}
                      className="hover:border-[var(--ink)] hover:text-[var(--ink)]"
                    >
                      Retry
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setShowPinDialog(true)}
                    style={{ ...actionButton, border: "1px solid var(--terra)", color: "var(--terra)" }}
                    className="hover:bg-[var(--terra)] hover:text-[var(--bg)]"
                  >
                    Unlock to edit
                  </button>
                </div>
              </div>
            ) : null}

            {banner ? (
              <p role="alert" style={{ ...alertBox, marginTop: 16 }}>
                {banner}
              </p>
            ) : null}

            <h2 className="listTitle">
              Players <span>{players.length}</span>
            </h2>
            <motion.div
              style={{ marginTop: 20, display: "grid", gap: 12 }}
              className="seats ledgerSeats"
            >
              <AnimatePresence mode="popLayout">
                {players.map((player) => (
                  <PlayerCard
                    key={player.id}
                    player={player}
                    buyInAmount={session.buy_in_amount}
                    isHost={isHost}
                    pendingDelta={pending[player.id] ?? null}
                    error={playerErrors[player.id] ?? null}
                    onAdjust={(delta) => void adjustBuyIn(player, delta)}
                    onRemove={() => {
                      setDeleteError("");
                      setDeletePlayerId(player.id);
                    }}
                  />
                ))}

                {isHost && players.length >= MAX_PLAYERS ? (
                  <motion.article
                    key="ghost-full"
                    variants={cardVariants}
                    style={{
                      display: "flex",
                      minHeight: 120,
                      alignItems: "center",
                      justifyContent: "center",
                      border: "1px dashed var(--rule)",
                      padding: 20,
                      opacity: 0.6,
                    }}
                  >
                    <p style={monoLabel}>table full · {MAX_PLAYERS} players max.</p>
                  </motion.article>
                ) : null}

                {isHost && players.length < MAX_PLAYERS && !isAddFormOpen ? (
                  <motion.button
                    key="ghost-add"
                    type="button"
                    variants={cardVariants}
                    onClick={() => setIsAddFormOpen(true)}
                    whileTap={{ scale: 0.98 }}
                    style={{
                      display: "flex",
                      minHeight: 120,
                      minWidth: 0,
                      width: "100%",
                      cursor: "pointer",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      border: "1px dashed var(--rule-strong)",
                      background: "transparent",
                      padding: 20,
                      transition: "border-color 0.15s ease, background 0.15s ease",
                    }}
                    className="hover:border-[var(--ink-mute)] hover:bg-[var(--bg-elev)]"
                  >
                    <span
                      aria-hidden="true"
                      style={{ fontSize: 28, fontWeight: 300, color: "var(--ink-soft)" }}
                    >
                      +
                    </span>
                    <span style={{ ...monoLabel, marginTop: 6, color: "var(--ink-soft)" }}>
                      Add player
                    </span>
                  </motion.button>
                ) : null}

                {isHost && players.length < MAX_PLAYERS && isAddFormOpen ? (
                  <motion.form
                    key="ghost-form"
                    variants={cardVariants}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void addPlayer();
                    }}
                    style={{
                      minWidth: 0,
                      border: "1px solid var(--rule)",
                      background: "var(--bg-card)",
                      padding: 16,
                    }}
                  >
                    <label htmlFor={addInputId} style={monoLabel}>
                      New player
                    </label>
                    <input
                      id={addInputId}
                      autoFocus
                      type="text"
                      autoComplete="off"
                      enterKeyHint="done"
                      maxLength={40}
                      placeholder="Name or @handle"
                      value={newPlayerName}
                      aria-invalid={addPlayerError ? true : undefined}
                      aria-describedby={addPlayerError ? addErrorId : undefined}
                      onChange={(e) => {
                        setNewPlayerName(e.target.value);
                        setAddPlayerError("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") closeAddForm();
                      }}
                      style={{
                        marginTop: 8,
                        height: 44,
                        width: "100%",
                        border: `1px solid ${addPlayerError ? "var(--terra)" : "var(--rule)"}`,
                        background: "var(--bg-elev)",
                        padding: "0 12px",
                        fontSize: 16,
                        color: "var(--ink)",
                        outline: "none",
                        transition: "border-color 0.15s ease",
                      }}
                      className="placeholder:text-[var(--ink-mute)]/60 focus:border-[var(--ink)]"
                    />
                    {addPlayerError ? (
                      <p
                        id={addErrorId}
                        role="alert"
                        style={{ marginTop: 6, fontSize: 13, color: "var(--terra)" }}
                      >
                        {addPlayerError}
                      </p>
                    ) : null}
                    <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
                      <button
                        type="button"
                        onClick={closeAddForm}
                        style={{
                          ...actionButton,
                          flex: 1,
                          border: "1px solid var(--rule)",
                          color: "var(--ink-soft)",
                        }}
                        className="hover:border-[var(--terra)] hover:text-[var(--ink)]"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={!newPlayerName.trim() || isAddingPlayer}
                        style={{
                          ...actionButton,
                          flex: 1,
                          border: "1px solid var(--felt)",
                          color: "var(--felt)",
                        }}
                        className="enabled:hover:bg-[var(--felt)] enabled:hover:text-[var(--bg)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {isAddingPlayer ? "adding..." : "Add"}
                      </button>
                    </div>
                  </motion.form>
                ) : null}
              </AnimatePresence>
            </motion.div>

            {/* End session footer */}
            {isHost ? (
              <div className="finishCard">
                <div
                  style={{ display: "grid", gap: 14 }}
                  className="sm:grid-cols-[1fr_auto] sm:items-center"
                >
                  <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--ink-soft)", maxWidth: 480 }}>
                    <strong>Ready to settle?</strong> Count each player’s chips before closing the table.
                  </p>
                  <Link
                    href={`/session/${sessionId}/end`}
                    className="btn-terra"
                    style={{ minHeight: 48 }}
                  >
                    End session
                  </Link>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </main>
  );
}
