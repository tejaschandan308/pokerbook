"use client";

import type { FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { supabase } from "@/lib/supabase";
import { formatCurrency, listNames, plural } from "@/lib/format";
import { isInvalidPinError } from "@/lib/host-access";
import {
  MAX_CHIP_VALUE,
  MAX_CORRECTION_SHARE,
  classifyChipInput,
  parseChipValue,
  planEqualCorrection,
  summarizeCounts,
  type CorrectionPlan,
  type CountRow,
} from "@/lib/final-count";
import {
  diffAgainstServer,
  finaliseCounts,
  type FinalCount,
  type FinaliseApi,
  type FinaliseResult,
  type ServerState,
} from "@/lib/finalise";
import { useLiveSession, type LivePlayer } from "@/hooks/use-live-session";
import { useHostAccess, viewOnlyMessage } from "@/hooks/use-host-access";
import { AppHeader } from "@/components/ui/app-header";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Eyebrow } from "@/components/ui/eyebrow";
import { PageMessage } from "@/components/ui/page-message";
import { PinDialog } from "@/components/ui/pin-dialog";
import { StatCard } from "@/components/ui/stat-card";
import { MONO, SERIF, alertBox, monoButton, monoLabel } from "@/components/ui/styles";

/* ─── Animation constants ────────────────────────────────────────────────── */

const ease = [0.2, 0.7, 0.2, 1] as const;

const rowVariants = {
  hidden: { opacity: 0, y: 14 },
  show: { opacity: 1, y: 0, transition: { duration: 0.32, ease } },
};

function containerVariants(stagger = 0.07, delay = 0.1) {
  return {
    hidden: {},
    show: { transition: { staggerChildren: stagger, delayChildren: delay } },
  };
}

/* ─── Finalisation API (Supabase) ────────────────────────────────────────── */

function createFinaliseApi(sessionId: string, pin: string | null): FinaliseApi {
  const client = supabase!;
  return {
    async loadState(): Promise<ServerState> {
      const [sessionRes, playersRes] = await Promise.all([
        client.from("sessions").select("status,buy_in_amount").eq("id", sessionId).single(),
        client
          .from("players")
          .select("id,name,total_buy_ins,final_chips")
          .eq("session_id", sessionId)
          .order("created_at", { ascending: true }),
      ]);
      if (sessionRes.error || playersRes.error || !sessionRes.data || !playersRes.data) {
        throw sessionRes.error ?? playersRes.error ?? new Error("load failed");
      }
      return { status: sessionRes.data.status, buyInAmount: sessionRes.data.buy_in_amount, players: playersRes.data };
    },
    async finalizeAtomic(counts) {
      const { error } = await client.rpc("finalize_session_with_pin", {
        p_session_id: sessionId,
        p_pin: pin,
        p_counts: counts.map((c) => ({ id: c.id, total_buy_ins: c.buyIns, final_chips: c.finalChips })),
      });
      if (!error) return { ok: true };
      const unavailable = error.code === "PGRST202" || error.code === "42883";
      if (unavailable && process.env.NODE_ENV !== "production") {
        console.warn(
          "[pokerbook] finalize_session_with_pin is not installed, so final counts can't be saved. See supabase/pending/README.md.",
        );
      }
      return { ok: false, unavailable, error };
    },
    isInvalidPin: isInvalidPinError,
  };
}

type SaveState = { status: "idle" } | { status: "saving" } | { status: "error"; message: string; short: string };

function describeFailure(result: Extract<FinaliseResult, { ok: false }>, counts: FinalCount[]) {
  if (result.invalidPin) {
    return { message: "Your host PIN no longer works. Unlock again to save — your counts are still here.", short: "PIN needed." };
  }
  switch (result.stage) {
    case "invalid":
      return { message: "Some final chip values aren't whole rupees. Fix them, then save again.", short: "Check the counts." };
    case "unavailable":
      return {
        message:
          "Pokerbook can't save final counts safely right now, so nothing was saved and the table is still open. Your counts are still here — try again later.",
        short: "Can't save safely yet.",
      };
    case "revalidate":
      return { message: "Couldn't reach the table. Your counts are still here — check your connection and try again.", short: "Couldn't connect." };
    case "conflict": {
      const diff = result.latest ? diffAgainstServer(counts, result.latest.players) : null;
      const parts: string[] = [];
      if (diff?.buyInsChanged.length) parts.push(`${listNames(diff.buyInsChanged)}'s buy-ins changed`);
      if (diff?.added.length) parts.push(`${listNames(diff.added)} joined`);
      if (diff?.removed.length) parts.push(`${listNames(diff.removed)} left the table`);
      const what = parts.length ? parts.join("; ") : "The table changed";
      return { message: `${what} on another device. The numbers above are updated — check them and save again.`, short: "Table changed." };
    }
    case "unbalanced":
      return { message: "Totals no longer match the table bank. Check buy-ins and counts, then save again.", short: "Totals don't match." };
    case "save":
      return {
        message: "Couldn't save the counts. Nothing is final yet and your entries are still here — try again.",
        short: "Didn't finish saving.",
      };
    case "verify":
      return { message: "Couldn't confirm the counts saved correctly. Your entries are still here — try again.", short: "Couldn't confirm." };
    case "end":
      return { message: "Counts are saved, but the table didn't close. Try again to finish.", short: "Table didn't close." };
  }
}

/* ─── Main component ─────────────────────────────────────────────────────── */

export function EndSessionForm({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const live = useLiveSession(sessionId);
  const host = useHostAccess(sessionId);
  const { session, players, loadState } = live;

  const [chipEntries, setChipEntries] = useState<Record<string, string>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [pendingBuyIn, setPendingBuyIn] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const [buyInError, setBuyInError] = useState<{ playerId: string; message: string } | null>(null);
  const [correction, setCorrection] = useState<CorrectionPlan | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [showPinDialog, setShowPinDialog] = useState(false);

  const isEditing = session?.status === "ended";
  const isSaving = saveState.status === "saving";

  const rows = useMemo<CountRow[]>(
    () =>
      players.map((p: LivePlayer) => ({
        id: p.id,
        name: p.name,
        buyIns: p.total_buy_ins,
        finalChips: chipEntries[p.id] ?? (p.final_chips === null ? "" : String(p.final_chips)),
      })),
    [players, chipEntries],
  );

  const summary = useMemo(() => summarizeCounts(rows, session?.buy_in_amount ?? 0), [rows, session]);
  const { delta, tableBank, totalChips, missingNames, invalidNames } = summary;
  const canSubmitFinalCounts = host.isHost && delta === 0 && !isSaving;
  const correctionAllowed = delta !== null && delta !== 0 && tableBank > 0 && Math.abs(delta) / tableBank <= MAX_CORRECTION_SHARE;
  const showDeltaBar = loadState === "ready" && Boolean(session) && host.isHost && delta !== null && !isKeyboardOpen;

  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;

    const viewport = window.visualViewport;
    const initialHeight = viewport.height;

    function handleResize() {
      setIsKeyboardOpen(initialHeight - viewport.height > 150);
    }

    viewport.addEventListener("resize", handleResize);
    return () => viewport.removeEventListener("resize", handleResize);
  }, []);

  function updateChips(playerId: string, raw: string) {
    // Keep exactly what was typed; validation flags it rather than rewriting it.
    setChipEntries((current) => ({ ...current, [playerId]: raw }));
    if (saveState.status === "error") setSaveState({ status: "idle" });
  }

  async function adjustBuyIn(row: CountRow, buyDelta: 1 | -1) {
    if (!supabase || pendingRef.current || !host.isHost || isSaving) return;
    if (buyDelta < 0 && row.buyIns <= 1) return;

    pendingRef.current = true;
    setPendingBuyIn(row.id);
    setBuyInError(null);

    const { data, error } = await supabase
      .rpc("adjust_player_buy_in", { player_id: row.id, p_delta: buyDelta, p_pin: host.pin })
      .single<LivePlayer>();

    pendingRef.current = false;
    setPendingBuyIn(null);

    if (error || !data) {
      if (isInvalidPinError(error)) host.revoke();
      else setBuyInError({ playerId: row.id, message: "Didn't save. Try again." });
      void live.refresh();
      return;
    }
    live.applyPlayer(data);
    live.notifyPeers();
    setAnnouncement(`${data.name}: ${plural(data.total_buy_ins, "buy-in")}.`);
  }

  function openCorrection() {
    setCorrection(planEqualCorrection(rows, tableBank));
  }

  function applyCorrection() {
    if (!correction?.ok) return;
    setChipEntries((current) => {
      const next = { ...current };
      for (const a of correction.adjustments) next[a.id] = String(a.to);
      return next;
    });
    setCorrection(null);
    setAnnouncement("Counts adjusted. The total now matches the table bank.");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || isSaving || !session) return;

    setShowErrors(true);
    if (summary.delta === null) {
      const firstMissing = rows.find((r) => parseChipValue(r.finalChips) === null);
      if (firstMissing) document.getElementById(`final-chips-${firstMissing.id}`)?.focus();
      return;
    }
    if (summary.delta !== 0) return;

    const counts: FinalCount[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      buyIns: r.buyIns,
      finalChips: parseChipValue(r.finalChips) as number,
    }));

    setSaveState({ status: "saving" });
    const result = await finaliseCounts(counts, createFinaliseApi(sessionId, host.pin));

    if (result.ok) {
      live.notifyPeers();
      setAnnouncement("Saved. Opening the summary.");
      router.push(`/session/${sessionId}/summary`);
      return;
    }

    const failure = describeFailure(result, counts);
    // The visible role="alert" announces the failure; don't repeat it in the live region.
    setSaveState({ status: "error", ...failure });
    if (result.invalidPin) host.revoke();
    if (result.latest || result.stage === "conflict" || result.stage === "unbalanced") void live.refresh();
  }

  const backHref = isEditing ? `/session/${sessionId}/summary` : `/session/${sessionId}`;

  /* ─── Render ──────────────────────────────────────────────────────────── */

  const gate =
    loadState === "loading" || (loadState === "ready" && host.isChecking) ? (
      <PageMessage busy eyebrow="loading" headline="counting the table." />
    ) : loadState === "missing" ? (
      <PageMessage
        eyebrow="not found"
        headline="no table here."
        body="Check the link with your host and try again."
        action={
          <Link href="/" className="btn-ghost-felt" style={{ minHeight: 44 }}>
            go home.
          </Link>
        }
      />
    ) : loadState === "error" ? (
      <PageMessage
        eyebrow="can't connect"
        headline="couldn't load this one."
        body="Pokerbook couldn't reach the table. Check your connection and try again."
        action={
          <button type="button" onClick={() => void live.refresh()} className="btn-ghost-felt" style={{ minHeight: 44 }}>
            try again.
          </button>
        }
      />
    ) : host.access.mode === "viewer" ? (
      <PageMessage
        eyebrow="view only"
        headline="host PIN needed."
        body={
          <>
            Only the host can enter final counts. {viewOnlyMessage(host.access)}
          </>
        }
        action={
          <>
            <button
              type="button"
              onClick={() => setShowPinDialog(true)}
              style={{ ...monoButton, border: "1px solid var(--terra)", color: "var(--terra)" }}
              className="hover:bg-[var(--terra)] hover:text-[var(--bg)]"
            >
              unlock to edit.
            </button>
            <Link
              href={backHref}
              style={{ ...monoButton, border: "1px solid var(--rule-strong)", color: "var(--ink-soft)", textDecoration: "none" }}
              className="hover:border-[var(--ink)] hover:text-[var(--ink)]"
            >
              back to the table.
            </Link>
          </>
        }
      />
    ) : null;

  return (
    <>
      <main
        style={{
          background: "var(--bg)",
          color: "var(--ink)",
          minHeight: "100dvh",
          position: "relative",
          overflowX: "hidden",
        }}
      >
        <div className="felt-motif" />
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>

        <PinDialog
          open={showPinDialog}
          onClose={() => setShowPinDialog(false)}
          onUnlock={async (pin) => {
            const result = await host.unlock(pin);
            if (result === "ok") {
              setShowPinDialog(false);
              if (saveState.status === "error") setSaveState({ status: "idle" });
            }
            return result;
          }}
        />

        <Dialog
          open={correction !== null}
          onClose={() => setCorrection(null)}
          eyebrow="even split"
          title={
            correction?.ok
              ? `spread the ${formatCurrency(Math.abs(correction.delta))} ${correction.delta > 0 ? "overage" : "shortfall"}?`
              : "can't split this evenly."
          }
          description={
            correction?.ok ? (
              <>
                This {correction.delta > 0 ? "takes" : "adds"} the same amount{" "}
                {correction.delta > 0 ? "from" : "to"} every player&apos;s final chips so the total matches the{" "}
                {formatCurrency(tableBank)} bank. Only use it if you can&apos;t find the miscount.
              </>
            ) : correction && !correction.ok && correction.reason === "negative" ? (
              <>
                Splitting it would put {listNames(correction.blockedNames)} below ₹0. Recount and correct the chips by
                hand.
              </>
            ) : (
              <>Recount the chips and correct them by hand.</>
            )
          }
          maxWidth={420}
        >
          {correction?.ok ? (
            <ul style={{ marginTop: 14, listStyle: "none", padding: 0, display: "grid", gap: 6 }}>
              {correction.adjustments.map((a) => (
                <li
                  key={a.id}
                  className="tnum"
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 12,
                    borderBottom: "1px solid var(--rule)",
                    paddingBottom: 6,
                    fontSize: 14,
                  }}
                >
                  <span style={{ fontFamily: SERIF, fontStyle: "italic", fontSize: 17, overflowWrap: "anywhere", minWidth: 0 }}>
                    {a.name}
                  </span>
                  <span style={{ fontFamily: MONO, fontSize: 12, color: "var(--ink-soft)", flexShrink: 0 }}>
                    {formatCurrency(a.from)} → <span style={{ color: "var(--ink)" }}>{formatCurrency(a.to)}</span>{" "}
                    <span style={{ color: a.change < 0 ? "var(--neg)" : "var(--pos)" }}>
                      ({a.change > 0 ? "+" : "−"}
                      {formatCurrency(Math.abs(a.change))})
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <DialogActions>
            {correction?.ok ? (
              <>
                <button
                  type="button"
                  onClick={() => setCorrection(null)}
                  style={{ ...monoButton, flex: 1, border: "1px solid var(--rule)", color: "var(--ink-soft)" }}
                  className="hover:border-[var(--terra)] hover:text-[var(--ink)]"
                >
                  cancel.
                </button>
                <button
                  type="button"
                  onClick={applyCorrection}
                  style={{ ...monoButton, flex: 1, border: "1px solid var(--ink)", background: "var(--ink)", color: "var(--bg)" }}
                  className="hover:bg-[var(--terra)] hover:border-[var(--terra)]"
                >
                  apply split.
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setCorrection(null)}
                style={{ ...monoButton, flex: 1, border: "1px solid var(--rule-strong)", color: "var(--ink)" }}
                className="hover:border-[var(--ink)]"
              >
                ok, i&apos;ll recount.
              </button>
            )}
          </DialogActions>
        </Dialog>

        <div
          style={{
            position: "relative",
            zIndex: 1,
            width: "100%",
            boxSizing: "border-box",
            maxWidth: 1000,
            margin: "0 auto",
            padding: "0 16px 64px",
          }}
          className="sm:px-10"
        >
          <AppHeader
            right={
              <span
                style={{
                  fontFamily: MONO,
                  fontSize: 11,
                  fontWeight: 500,
                  letterSpacing: "0.16em",
                  textTransform: "uppercase",
                  color: "var(--terra)",
                  whiteSpace: "nowrap",
                }}
              >
                {isEditing ? "edit values" : "end session"}
              </span>
            }
          />

          {gate}

          {!gate && session ? (
            <form id="end-session-form" noValidate onSubmit={handleSubmit} style={{ paddingTop: 24 }}>
              {/* ── Page header ── */}
              <header
                style={{ display: "grid", gap: 20, borderBottom: "1px solid var(--rule)", paddingBottom: 24 }}
                className="lg:grid-cols-[1fr_auto] lg:items-end lg:gap-6 lg:pb-8"
              >
                <div>
                  <Eyebrow>
                    <span aria-hidden="true">♦ </span>
                    {isEditing ? "edit values" : "final count"}
                  </Eyebrow>
                  <h1 style={{ marginTop: 12 }}>
                    <span
                      style={{
                        display: "block",
                        fontFamily: SERIF,
                        fontSize: "clamp(38px, 9vw, 80px)",
                        fontWeight: 400,
                        lineHeight: 0.95,
                        letterSpacing: "-0.02em",
                        color: "var(--ink)",
                      }}
                    >
                      final
                    </span>
                    <span
                      style={{
                        display: "block",
                        fontFamily: SERIF,
                        fontStyle: "italic",
                        fontSize: "clamp(38px, 9vw, 80px)",
                        fontWeight: 400,
                        lineHeight: 0.95,
                        letterSpacing: "-0.015em",
                        color: "var(--terra)",
                        marginTop: 2,
                      }}
                    >
                      count.
                    </span>
                  </h1>
                  <p style={{ marginTop: 14, fontSize: 14, lineHeight: 1.55, color: "var(--ink-soft)", maxWidth: 480 }}>
                    Fix buy-ins if the table memory was off, then enter everyone&apos;s final chips in rupees.
                  </p>
                </div>

                <motion.div
                  variants={containerVariants(0.07, 0.2)}
                  initial="hidden"
                  animate="show"
                  style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}
                  className="lg:min-w-[440px]"
                >
                  <StatCard label="buy-in" value={formatCurrency(session.buy_in_amount)} />
                  <StatCard label="buy-ins" value={String(summary.totalBuyIns)} />
                  <StatCard label="table bank" value={formatCurrency(tableBank)} />
                </motion.div>
              </header>

              {/* ── Player rows ── */}
              <motion.div
                variants={containerVariants(0.06, 0.3)}
                initial="hidden"
                animate="show"
                style={{ marginTop: 20, display: "grid", gap: 10 }}
              >
                {rows.map((row) => {
                  const canDecrement = row.buyIns > 1;
                  const isAdjusting = pendingBuyIn === row.id;
                  const anyPending = pendingBuyIn !== null || isSaving;
                  const chipInput = classifyChipInput(row.finalChips);
                  // Malformed text is flagged as soon as it's typed; a blank only after a save attempt.
                  const chipError =
                    chipInput.status === "invalid"
                      ? chipInput.reason === "too-large"
                        ? `too large — max ${formatCurrency(MAX_CHIP_VALUE)}.`
                        : "whole rupees only — digits, no signs or decimals."
                      : chipInput.status === "blank" && showErrors
                        ? "needs a count (₹0 is fine)."
                        : null;
                  const chipsInvalid = chipError !== null;
                  const chipErrorId = `final-chips-error-${row.id}`;
                  const rowBuyInError = buyInError?.playerId === row.id ? buyInError.message : null;

                  return (
                    <motion.article
                      key={row.id}
                      variants={rowVariants}
                      aria-label={row.name}
                      style={{
                        minWidth: 0,
                        border: `1px solid ${chipsInvalid ? "var(--terra)" : "var(--rule)"}`,
                        background: "var(--bg-card)",
                        padding: 16,
                      }}
                      className="sm:p-5"
                    >
                      <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-8">
                        {/* Name + in-for */}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="flex min-w-0 items-baseline justify-between gap-3 lg:block">
                            <p
                              style={{
                                fontFamily: SERIF,
                                fontStyle: "italic",
                                fontSize: 24,
                                fontWeight: 400,
                                letterSpacing: "-0.01em",
                                lineHeight: 1.1,
                                color: "var(--ink)",
                                overflowWrap: "anywhere",
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              {row.name}
                            </p>
                            <p className="tnum lg:mt-1" style={{ ...monoLabel, flexShrink: 0, whiteSpace: "nowrap" }}>
                              in for {formatCurrency(row.buyIns * session.buy_in_amount)}
                            </p>
                          </div>
                        </div>

                        {/* Controls: BUY-INS + FINAL CHIPS */}
                        <div
                          style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10, minWidth: 0 }}
                          className="lg:w-[340px] lg:flex-shrink-0"
                        >
                          {/* BUY-INS stepper: [-][N][+] */}
                          <div role="group" aria-label={`Buy-ins for ${row.name}`}>
                            <p style={monoLabel} aria-hidden="true">
                              buy-ins
                            </p>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "stretch",
                                height: 44,
                                marginTop: 6,
                                border: "1px solid var(--rule-strong)",
                                background: "var(--bg-elev)",
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => void adjustBuyIn(row, -1)}
                                disabled={!canDecrement || anyPending}
                                aria-label={`Decrease buy-ins for ${row.name}`}
                                title={canDecrement ? undefined : "Minimum is one buy-in"}
                                style={{
                                  width: 40,
                                  flexShrink: 0,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  borderRight: "1px solid var(--rule-strong)",
                                  background: "var(--bg-card)",
                                  color: canDecrement ? "var(--ink-soft)" : "var(--ink-mute)",
                                  fontSize: 18,
                                  cursor: !canDecrement || anyPending ? "not-allowed" : "pointer",
                                  opacity: !canDecrement ? 0.35 : anyPending && !isAdjusting ? 0.5 : 1,
                                  transition: "opacity 0.15s ease, color 0.15s ease",
                                }}
                                className="enabled:hover:text-[var(--terra)]"
                              >
                                <span aria-hidden="true">−</span>
                              </button>

                              <div
                                style={{
                                  flex: 1,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  overflow: "hidden",
                                  position: "relative",
                                }}
                                className={isAdjusting ? "is-pending" : undefined}
                              >
                                <AnimatePresence mode="popLayout" initial={false}>
                                  <motion.span
                                    key={row.buyIns}
                                    initial={{ opacity: 0, y: -8 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: 8 }}
                                    transition={{ duration: 0.2, ease }}
                                    className="tnum"
                                    style={{
                                      display: "block",
                                      fontFamily: MONO,
                                      fontSize: 16,
                                      fontWeight: 500,
                                      lineHeight: 1,
                                      color: "var(--ink)",
                                    }}
                                  >
                                    {row.buyIns}
                                  </motion.span>
                                </AnimatePresence>
                              </div>

                              <button
                                type="button"
                                onClick={() => void adjustBuyIn(row, 1)}
                                disabled={anyPending}
                                aria-label={`Increase buy-ins for ${row.name}`}
                                style={{
                                  width: 40,
                                  flexShrink: 0,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  borderLeft: "1px solid var(--rule-strong)",
                                  background: "var(--bg-card)",
                                  color: "var(--ink-soft)",
                                  fontSize: 18,
                                  cursor: anyPending ? "not-allowed" : "pointer",
                                  opacity: anyPending && !isAdjusting ? 0.5 : 1,
                                  transition: "opacity 0.15s ease, color 0.15s ease",
                                }}
                                className="enabled:hover:text-[var(--terra)]"
                              >
                                <span aria-hidden="true">+</span>
                              </button>
                            </div>
                            {rowBuyInError ? (
                              <p role="alert" style={{ marginTop: 6, fontSize: 12, color: "var(--terra)" }}>
                                {rowBuyInError}
                              </p>
                            ) : null}
                          </div>

                          {/* Final chips input */}
                          <div>
                            <label htmlFor={`final-chips-${row.id}`} style={monoLabel}>
                              final chips
                            </label>
                            <div
                              style={{
                                marginTop: 6,
                                display: "flex",
                                height: 44,
                                alignItems: "center",
                                border: `1px solid ${chipsInvalid ? "var(--terra)" : "var(--rule)"}`,
                                background: "var(--bg-elev)",
                                padding: "0 10px",
                                transition: "border-color 0.15s ease",
                              }}
                              className="focus-within:border-[var(--terra)]"
                            >
                              <span
                                aria-hidden="true"
                                style={{ fontFamily: MONO, fontSize: 13, color: "var(--ink-mute)", marginRight: 6, flexShrink: 0 }}
                              >
                                ₹
                              </span>
                              <input
                                id={`final-chips-${row.id}`}
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                autoComplete="off"
                                enterKeyHint="next"
                                value={row.finalChips}
                                disabled={isSaving}
                                aria-invalid={chipsInvalid || undefined}
                                aria-describedby={chipsInvalid ? chipErrorId : undefined}
                                onChange={(event) => updateChips(row.id, event.target.value)}
                                placeholder="0"
                                className="tnum placeholder:text-[var(--ink-mute)]/50"
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  height: "100%",
                                  background: "transparent",
                                  border: "none",
                                  outline: "none",
                                  fontSize: 16,
                                  color: "var(--ink)",
                                }}
                              />
                            </div>
                            {chipsInvalid ? (
                              <p id={chipErrorId} style={{ marginTop: 6, fontSize: 12, color: "var(--terra)" }}>
                                {chipError}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </motion.article>
                  );
                })}
              </motion.div>

              {saveState.status === "error" ? (
                <div role="alert" style={{ ...alertBox, marginTop: 20 }}>
                  {saveState.message}
                  {host.access.mode === "viewer" ? (
                    <button
                      type="button"
                      onClick={() => setShowPinDialog(true)}
                      style={{ ...monoButton, marginTop: 10, border: "1px solid var(--terra)", color: "var(--terra)" }}
                    >
                      unlock again.
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div style={{ marginTop: 28, borderTop: "1px solid var(--rule)", paddingTop: 20 }}>
                <button
                  type="submit"
                  disabled={!canSubmitFinalCounts}
                  aria-describedby="final-count-status"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "100%",
                    minHeight: 48,
                    border: "1px solid var(--ink)",
                    background: "var(--ink)",
                    padding: "0 24px",
                    fontFamily: MONO,
                    fontSize: 12,
                    fontWeight: 500,
                    letterSpacing: "0.12em",
                    textTransform: "uppercase",
                    color: "var(--bg)",
                    cursor: canSubmitFinalCounts ? "pointer" : "not-allowed",
                    opacity: canSubmitFinalCounts ? 1 : 0.42,
                    transition: "background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease",
                  }}
                  className="sm:w-auto enabled:hover:bg-[var(--terra)] enabled:hover:border-[var(--terra)]"
                >
                  {saveState.status === "saving"
                    ? "saving…"
                    : saveState.status === "error"
                      ? "try again."
                      : isEditing
                        ? "save changes."
                        : "save & end session."}
                </button>
                <p
                  id="final-count-status"
                  aria-live="polite"
                  style={{
                    marginTop: 10,
                    fontFamily: MONO,
                    fontSize: 11,
                    letterSpacing: "0.12em",
                    textTransform: "uppercase",
                    lineHeight: 1.6,
                    color: delta === 0 ? "var(--pos)" : "var(--ink-mute)",
                  }}
                >
                  {invalidNames.length > 0
                    ? `fix the final chips for ${listNames(invalidNames)}.`
                    : missingNames.length > 0
                      ? `${plural(missingNames.length, "chip count")} left: ${listNames(missingNames)}.`
                      : delta === null
                        ? "fix the final chip values."
                      : delta === 0
                        ? "✓ chip counts match the bank."
                        : `${delta > 0 ? "over" : "short"} by ${formatCurrency(Math.abs(delta))} · ${formatCurrency(totalChips ?? 0)} counted / ${formatCurrency(tableBank)} bank.`}
                </p>
              </div>

              {/* Spacer so the last input isn't hidden behind the sticky bar */}
              <div aria-hidden="true" style={{ height: showDeltaBar ? 150 : 40 }} className={showDeltaBar ? "lg:h-24" : "lg:h-10"} />
            </form>
          ) : null}
        </div>
      </main>

      {/* Sticky action bar — fixed to bottom, outside <main> to avoid overflow clipping.
          Hidden while the mobile keyboard is open so it doesn't cover the inputs. */}
      {showDeltaBar && delta !== null ? (
        <div
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 10,
            borderTop: "1px solid var(--rule)",
            background: "var(--bg-inset)",
            boxShadow: "0 -4px 20px rgba(0,0,0,0.35)",
            paddingBottom: "env(safe-area-inset-bottom)",
          }}
        >
          <div style={{ maxWidth: 1000, margin: "0 auto", padding: "0 16px" }} className="sm:px-10">
            <div className="flex flex-col gap-2.5 py-3 lg:flex-row lg:items-center lg:justify-between lg:gap-6 lg:py-4">
              <div className="min-w-0 flex-1 text-center lg:text-left">
                {saveState.status === "error" ? (
                  <p style={{ fontSize: 13, lineHeight: 1.5, color: "var(--terra)" }}>{saveState.short} Your counts are kept.</p>
                ) : delta === 0 ? (
                  <p
                    style={{
                      fontFamily: MONO,
                      fontSize: 11,
                      letterSpacing: "0.16em",
                      textTransform: "uppercase",
                      color: "var(--pos)",
                    }}
                  >
                    ✓ chip counts match · {formatCurrency(tableBank)}
                  </p>
                ) : correctionAllowed ? (
                  <p className="tnum" style={{ fontSize: 13, lineHeight: 1.5, color: "var(--terra)" }}>
                    {delta > 0 ? "Over" : "Short"} by {formatCurrency(Math.abs(delta))}
                    <span style={{ color: "var(--ink-soft)" }}>
                      {" "}
                      · {formatCurrency(totalChips ?? 0)} counted / {formatCurrency(tableBank)} bank
                    </span>
                  </p>
                ) : (
                  <p className="tnum" style={{ fontSize: 13, lineHeight: 1.5, color: "var(--terra)" }}>
                    Off by {formatCurrency(Math.abs(delta))} — too much to split. Recount chips or check buy-ins.
                  </p>
                )}
              </div>

              <div className="flex w-full items-center lg:w-auto lg:shrink-0">
                {delta === 0 ? (
                  <button
                    type="submit"
                    form="end-session-form"
                    disabled={isSaving}
                    style={{
                      ...monoButton,
                      flex: 1,
                      minHeight: 48,
                      border: "1px solid var(--ink)",
                      background: "var(--ink)",
                      color: "var(--bg)",
                      cursor: isSaving ? "wait" : "pointer",
                      opacity: isSaving ? 0.6 : 1,
                    }}
                    className="lg:flex-none lg:px-6 enabled:hover:bg-[var(--terra)] enabled:hover:border-[var(--terra)]"
                  >
                    {saveState.status === "saving"
                      ? "saving…"
                      : saveState.status === "error"
                        ? "try again."
                        : isEditing
                          ? "save changes."
                          : "save & end session."}
                  </button>
                ) : correctionAllowed ? (
                  <button
                    type="button"
                    onClick={openCorrection}
                    style={{ ...monoButton, flex: 1, border: "1px solid var(--rule-strong)", color: "var(--ink-soft)" }}
                    className="lg:flex-none lg:px-5 hover:border-[var(--terra)] hover:text-[var(--ink)]"
                  >
                    review even split…
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
