"use client";

import { TableMembership } from "@/components/table-membership";
import { LiveFelt } from "@/components/live-felt";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { buildSessionUrl } from "@/lib/session-links";
import { formatCurrency, plural } from "@/lib/format";
import { findNameProblem, NAME_PROBLEM_MESSAGES, normalizePlayerName } from "@/lib/player-names";
import { isInvalidPinError } from "@/lib/host-access";
import { copyText } from "@/lib/share";
import { useLiveSession, type LivePlayer, type SyncState } from "@/hooks/use-live-session";
import { useHostAccess, viewOnlyMessage } from "@/hooks/use-host-access";
import { CopyFallback } from "@/components/ui/copy-fallback";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { PageMessage } from "@/components/ui/page-message";
import { PinDialog } from "@/components/ui/pin-dialog";
import { actionButton, monoLabel } from "@/components/ui/styles";

const MAX_PLAYERS = 10;

function omit<T>(record: Record<string, T>, key: string) {
  const next = { ...record };
  delete next[key];
  return next;
}
const PIN_REJECTED = "Your host PIN no longer works. Unlock again to keep editing.";

function syncLabel(sync: SyncState) {
  switch (sync) {
    case "live":
      return "Live";
    case "offline":
      return "Offline · showing last update";
    case "fallback":
      return "Auto-refreshing";
    default:
      return "Connecting";
  }
}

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
    if (!isHost || !supabase || pendingRef.current.has(player.id)) return;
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
    <main className="tableFloor">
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

      <div className="floorWrap">
        <div className="floorNav">
          <Link href="/">‹ Home</Link>
          {loadState === "ready" && session ? (
            <button type="button" aria-label="Copy invite link" onClick={copyLink}>
              {copyState === "copied" ? "Link copied" : "Invite"}
            </button>
          ) : null}
        </div>
        {copyState === "failed" && (
          <CopyFallback label="invite link" text={shareUrl} onDismiss={() => setCopyState("idle")} />
        )}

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
          <div>
            <header className="floorHeader">
              <h1>{session.name || "Poker night"}</h1>
              <p>
                <span className="floorSync" data-sync={sync}>
                  {sessionSync}
                </span>
                <span aria-hidden="true">·</span>
                <span>{formatCurrency(session.buy_in_amount)} buy-in</span>
                {!host.isChecking ? (
                  <><span aria-hidden="true">·</span><span>{isHost ? "Editing" : "View only"}</span></>
                ) : null}
              </p>
            </header>

            {banner ? <p className="floorError" role="alert">{banner}</p> : null}

            <LiveFelt players={players} buyIn={session.buy_in_amount} canEdit={isHost}
              pending={pending} errors={playerErrors}
              onAdjust={(player, delta) => void adjustBuyIn(player, delta)}
              onRemove={(player) => {
                setDeleteError("");
                setDeletePlayerId(player.id);
              }} />

            {/* Access state */}
            {host.isChecking ? (
              <p role="status" style={{ ...monoLabel, marginTop: 16 }}>
                checking edit access…
              </p>
            ) : null}
            {host.access.mode === "viewer" ? (
              <div className="floorAccess">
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
                    View only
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

            <div className="floorTools">
              {session.short_code ? <p>Table code <code>{session.short_code}</code></p> : null}
              {isHost && players.length < MAX_PLAYERS && !isAddFormOpen ? (
                <button type="button" className="floorSecondary" aria-label="Add player" onClick={() => setIsAddFormOpen(true)}>
                  + Add player
                </button>
              ) : null}
              {isHost && players.length >= MAX_PLAYERS ? <p>Table full · {MAX_PLAYERS} players</p> : null}
            </div>
            {isHost && players.length < MAX_PLAYERS && isAddFormOpen ? (
              <form
                className="floorForm"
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
              </form>
            ) : null}

            <TableMembership sessionId={sessionId} players={players} pin={host.pin} />
            {isHost ? (
              <div className="floorFinish">
                <Link href={`/session/${sessionId}/end`}>End session</Link>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </main>
  );
}
