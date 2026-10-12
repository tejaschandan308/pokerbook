"use client";

import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { computeSettlements, type Settlement } from "@/lib/settlements";
import { formatCurrency, formatPnL, listNames, plural } from "@/lib/format";
import { shareOrCopy } from "@/lib/share";
import { useLiveSession, type LivePlayer, type LiveSession } from "@/hooks/use-live-session";
import { useHostAccess } from "@/hooks/use-host-access";
import { AppHeader } from "@/components/ui/app-header";
import { CopyFallback } from "@/components/ui/copy-fallback";
import { Eyebrow } from "@/components/ui/eyebrow";
import { PageMessage } from "@/components/ui/page-message";
import { PinDialog } from "@/components/ui/pin-dialog";
import { StatCard } from "@/components/ui/stat-card";
import { MONO, SERIF, monoButton, monoLabel } from "@/components/ui/styles";

type PlayerPnL = LivePlayer & {
  inFor: number;
  net: number;
};

type PillType = "bigwin" | "cooked" | "even";

const dateFormatter = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const shortDateFormatter = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

function buildShareText(session: LiveSession, settlements: Settlement[], tableBank: number): string {
  const title = session.name ? `settle up — ${session.name}` : "settle up";
  const lines: string[] = [title];

  if (session.ended_at) {
    lines.push(shortDateFormatter.format(new Date(session.ended_at)));
  }

  if (settlements.length === 0) {
    lines.push("everyone's even. nothing to settle. ♠");
    lines.push(`table bank: ${formatCurrency(tableBank)}`);
  } else {
    for (const s of settlements) {
      lines.push(`${s.fromName.toLowerCase()} pays ${s.toName.toLowerCase()} ${formatCurrency(s.amount)}`);
    }
    lines.push(`table bank: ${formatCurrency(tableBank)}`);
    lines.push("all clear ♠");
  }

  return lines.join("\n");
}

// ─── Animation variants ───────────────────────────────────────────────────────

const ease = [0.2, 0.7, 0.2, 1] as const;

const containerVariants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.06 } },
};

const rowVariants = {
  hidden: { opacity: 0, y: 14 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.25, ease } },
};

const settleVariants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.2, ease } },
  exit: { opacity: 0, y: -4, transition: { duration: 0.15 } },
};

// ─── Status pill ──────────────────────────────────────────────────────────────

const PILL_CONFIG: Record<PillType, { label: string; color: string; bg: string; borderColor: string }> = {
  bigwin: {
    label: "BIG WIN ▲",
    color: "var(--pos)",
    bg: "color-mix(in srgb, var(--pos) 12%, transparent)",
    borderColor: "color-mix(in srgb, var(--pos) 35%, transparent)",
  },
  cooked: {
    label: "COOKED ▼",
    color: "var(--neg)",
    bg: "color-mix(in srgb, var(--neg) 12%, transparent)",
    borderColor: "color-mix(in srgb, var(--neg) 35%, transparent)",
  },
  even: {
    label: "EVEN",
    color: "var(--ink-mute)",
    bg: "color-mix(in srgb, var(--ink-mute) 12%, transparent)",
    borderColor: "color-mix(in srgb, var(--ink-mute) 30%, transparent)",
  },
};

function StatusPill({ pill }: { pill: PillType }) {
  const { label, color, bg, borderColor } = PILL_CONFIG[pill];
  return (
    <motion.span
      initial={{ opacity: 0, scale: 0.85 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.2, delay: 0.15 }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        fontFamily: MONO,
        fontSize: 9,
        fontWeight: 500,
        letterSpacing: "0.12em",
        textTransform: "uppercase",
        color,
        background: bg,
        border: `1px solid ${borderColor}`,
        padding: "2px 7px",
        lineHeight: 1.6,
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </motion.span>
  );
}

// ─── Payment row ──────────────────────────────────────────────────────────────

function PaymentRow({ name, amount, direction }: { name: string; amount: number; direction: "to" | "from" }) {
  const color = direction === "to" ? "var(--terra)" : "var(--pos)";
  return (
    <li
      style={{
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: 12,
        border: "1px solid var(--rule)",
        background: "var(--bg-elev)",
        padding: "12px 14px",
        minHeight: 48,
      }}
    >
      <span style={{ fontSize: 16, color: "var(--ink)", minWidth: 0, overflowWrap: "anywhere" }}>
        <span aria-hidden="true" style={{ marginRight: 8, color }}>
          {direction === "to" ? "→" : "←"}
        </span>
        <span className="sr-only">{direction === "to" ? "pays " : "receives from "}</span>
        <span style={{ fontFamily: SERIF, fontStyle: "italic", fontSize: 18 }}>
          {direction === "from" ? <span aria-hidden="true">from </span> : null}
          {name}
        </span>
      </span>
      <span
        className="tnum"
        style={{ flexShrink: 0, fontFamily: MONO, fontSize: 15, fontWeight: 500, color }}
      >
        {formatCurrency(amount)}
      </span>
    </li>
  );
}

// ─── Main view ────────────────────────────────────────────────────────────────

export function SummaryView({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const live = useLiveSession(sessionId);
  const host = useHostAccess(sessionId);
  const { session, players, loadState } = live;

  const [view, setView] = useState<"payer" | "receiver">("payer");
  const [shareState, setShareState] = useState<"idle" | "shared" | "copied" | "failed">("idle");
  const [shareText, setShareText] = useState("");
  const [showPinDialog, setShowPinDialog] = useState(false);

  useEffect(() => {
    if (session?.status === "active") router.replace(`/session/${sessionId}`);
  }, [router, session?.status, sessionId]);

  const totalBuyIns = useMemo(() => players.reduce((sum, p) => sum + p.total_buy_ins, 0), [players]);
  const tableBank = session ? totalBuyIns * session.buy_in_amount : 0;
  const missingNames = useMemo(() => players.filter((p) => p.final_chips === null).map((p) => p.name), [players]);
  const hasMissingChips = missingNames.length > 0;
  const totalFinalChips = useMemo(() => players.reduce((sum, p) => sum + (p.final_chips ?? 0), 0), [players]);
  const delta = totalFinalChips - tableBank;
  const isBalanced = players.length > 0 && !hasMissingChips && delta === 0;

  const sortedPlayers = useMemo<PlayerPnL[]>(() => {
    const buyInAmount = session?.buy_in_amount ?? 0;
    return players
      .map((p) => {
        const inFor = p.total_buy_ins * buyInAmount;
        const net = (p.final_chips ?? 0) - inFor;
        return { ...p, inFor, net };
      })
      .sort((a, b) => b.net - a.net);
  }, [players, session]);

  // Only settle a balanced table; computeSettlements refuses anything else.
  const settlements = useMemo<Settlement[] | null>(() => {
    if (!isBalanced) return null;
    try {
      return computeSettlements(sortedPlayers.map((p) => ({ playerId: p.id, name: p.name, netPnL: p.net })));
    } catch {
      return null;
    }
  }, [isBalanced, sortedPlayers]);

  // Pill assignment: BIG WIN for top positive, COOKED for bottom negative,
  // EVEN for exactly ₹0. No pills if only one player.
  const pillMap = useMemo(() => {
    const map = new Map<string, PillType>();
    if (sortedPlayers.length <= 1) return map;

    const positives = sortedPlayers.filter((p) => p.net > 0);
    const negatives = sortedPlayers.filter((p) => p.net < 0);
    const topNet = positives.length > 0 ? Math.max(...positives.map((p) => p.net)) : null;
    const bottomNet = negatives.length > 0 ? Math.min(...negatives.map((p) => p.net)) : null;

    for (const p of sortedPlayers) {
      if (p.final_chips === null) continue;
      if (p.net === 0) map.set(p.id, "even");
      else if (topNet !== null && p.net === topNet) map.set(p.id, "bigwin");
      else if (bottomNet !== null && p.net === bottomNet) map.set(p.id, "cooked");
    }
    return map;
  }, [sortedPlayers]);

  const byPayer = useMemo(() => {
    const map = new Map<string, { id: string; name: string; payments: { id: string; name: string; amount: number }[] }>();
    for (const s of settlements ?? []) {
      if (!map.has(s.fromPlayerId)) map.set(s.fromPlayerId, { id: s.fromPlayerId, name: s.fromName, payments: [] });
      map.get(s.fromPlayerId)!.payments.push({ id: s.toPlayerId, name: s.toName, amount: s.amount });
    }
    return Array.from(map.values());
  }, [settlements]);

  const byReceiver = useMemo(() => {
    const map = new Map<string, { id: string; name: string; receipts: { id: string; name: string; amount: number }[] }>();
    for (const s of settlements ?? []) {
      if (!map.has(s.toPlayerId)) map.set(s.toPlayerId, { id: s.toPlayerId, name: s.toName, receipts: [] });
      map.get(s.toPlayerId)!.receipts.push({ id: s.fromPlayerId, name: s.fromName, amount: s.amount });
    }
    return Array.from(map.values());
  }, [settlements]);

  const everyoneEven = settlements !== null && settlements.length === 0;

  async function handleShare() {
    if (!session || settlements === null) return;
    const text = buildShareText(session, settlements, tableBank);
    setShareText(text);
    const outcome = await shareOrCopy({ text, title: session.name ?? "settle up" });
    if (outcome === "cancelled") return;
    setShareState(outcome);
    if (outcome === "shared" || outcome === "copied") {
      window.setTimeout(() => setShareState((s) => (s === outcome ? "idle" : s)), 2500);
    }
  }

  const fixCountsHref = `/session/${sessionId}/end`;

  const holdReason = hasMissingChips
    ? `No final count for ${listNames(missingNames)}.`
    : delta !== 0
      ? `Final chips (${formatCurrency(totalFinalChips)}) are ${delta > 0 ? "over" : "short"} the table bank (${formatCurrency(tableBank)}) by ${formatCurrency(Math.abs(delta))}.`
      : players.length === 0
        ? "No players at this table."
        : "These numbers can't be settled yet.";

  return (
    <main style={{ minHeight: "100dvh", background: "var(--bg)", color: "var(--ink)", overflowX: "hidden" }}>
      <PinDialog
        open={showPinDialog}
        onClose={() => setShowPinDialog(false)}
        onUnlock={async (pin) => {
          const result = await host.unlock(pin);
          if (result === "ok") setShowPinDialog(false);
          return result;
        }}
      />
      <div
        style={{ maxWidth: 1100, margin: "0 auto", padding: "0 16px calc(64px + env(safe-area-inset-bottom))" }}
        className="sm:px-10"
      >
        <div style={{ position: "relative" }}>
          <div className="felt-motif" style={{ position: "fixed" }} />
          <div style={{ position: "relative", zIndex: 1 }}>
            <AppHeader
              right={
                <span
                  style={{
                    fontFamily: MONO,
                    fontSize: 11,
                    fontWeight: 500,
                    letterSpacing: "0.16em",
                    textTransform: "uppercase",
                    color: "var(--felt)",
                  }}
                >
                  ended
                </span>
              }
            />

            {loadState === "loading" || (loadState === "ready" && session?.status === "active") ? (
              <PageMessage busy eyebrow="loading" headline="counting the chips." />
            ) : null}

            {loadState === "missing" ? (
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
            ) : null}

            {loadState === "error" ? (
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
            ) : null}

            {loadState === "ready" && session && session.status !== "active" ? (
              <div style={{ paddingTop: 24, paddingBottom: 32 }}>
                {/* ── Hero heading ── */}
                <header
                  style={{ display: "grid", gap: 20, borderBottom: "1px solid var(--rule)", paddingBottom: 24 }}
                  className="lg:grid-cols-[1fr_auto] lg:items-end lg:gap-6 lg:pb-7"
                >
                  <div>
                    <Eyebrow style={{ color: "var(--felt)" }}>session ended</Eyebrow>

                    <h1 style={{ marginTop: 12 }}>
                      <span
                        style={{
                          display: "block",
                          fontFamily: SERIF,
                          fontStyle: "italic",
                          fontSize: "clamp(38px, 9vw, 72px)",
                          fontWeight: 400,
                          lineHeight: 0.95,
                          letterSpacing: "-0.02em",
                          color: "var(--terra)",
                        }}
                      >
                        from chaos,
                      </span>
                      <span
                        style={{
                          display: "block",
                          fontFamily: SERIF,
                          fontSize: "clamp(38px, 9vw, 72px)",
                          fontWeight: 400,
                          lineHeight: 0.95,
                          letterSpacing: "-0.015em",
                          color: "var(--ink)",
                          marginTop: 2,
                        }}
                      >
                        to clarity.
                      </span>
                    </h1>

                    {session.name || session.ended_at ? (
                      <p style={{ ...monoLabel, fontSize: 11, marginTop: 14, lineHeight: 1.6 }}>
                        {session.name ? <span style={{ color: "var(--ink-soft)" }}>{session.name}</span> : null}
                        {session.name && session.ended_at ? " · " : null}
                        {session.ended_at ? dateFormatter.format(new Date(session.ended_at)) : null}
                      </p>
                    ) : null}
                  </div>

                  <motion.div
                    initial="hidden"
                    animate="show"
                    variants={{ hidden: {}, show: { transition: { staggerChildren: 0.07, delayChildren: 0.1 } } }}
                    style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}
                    className="lg:min-w-[420px]"
                  >
                    <StatCard label="buy-ins" value={String(totalBuyIns)} />
                    <StatCard label="table bank" value={formatCurrency(tableBank)} />
                    <StatCard label="final chips" value={hasMissingChips ? "—" : formatCurrency(totalFinalChips)} />
                  </motion.div>
                </header>

                {/* ── Settle up first on phones; right column on desktop ── */}
                <div style={{ marginTop: 24 }} className="flex flex-col gap-8 lg:mt-8 lg:grid lg:grid-cols-[1.6fr_1fr] lg:items-start">
                  {/* ── Settle Up ── */}
                  <section aria-labelledby="settle-up-heading" className="lg:col-start-2 lg:row-start-1">
                    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}>
                      <Eyebrow as="h2" id="settle-up-heading" soft style={{ color: "var(--ink-soft)" }}>
                        settle up.
                      </Eyebrow>
                      {settlements && settlements.length > 0 ? (
                        <span style={monoLabel}>{plural(settlements.length, "payment")}</span>
                      ) : null}
                    </div>

                    {settlements === null ? (
                      <div
                        role="status"
                        style={{
                          marginTop: 12,
                          border: "1px solid var(--terra)",
                          background: "color-mix(in srgb, var(--terra) 8%, transparent)",
                          padding: "14px 16px",
                        }}
                      >
                        <p style={{ fontFamily: SERIF, fontStyle: "italic", fontSize: 24, lineHeight: 1.1, color: "var(--ink)" }}>
                          settle-up is on hold.
                        </p>
                        <p className="tnum" style={{ marginTop: 6, fontSize: 14, lineHeight: 1.55, color: "var(--ink-soft)" }}>
                          {holdReason} Payments appear once the counts add up.
                        </p>
                        {host.isHost ? (
                          <Link
                            href={fixCountsHref}
                            style={{ ...monoButton, marginTop: 12, border: "1px solid var(--terra)", color: "var(--terra)", textDecoration: "none" }}
                            className="hover:bg-[var(--terra)] hover:text-[var(--bg)]"
                          >
                            fix the counts.
                          </Link>
                        ) : (
                          <p style={{ marginTop: 10, fontSize: 13, lineHeight: 1.5, color: "var(--ink-soft)" }}>
                            Ask the host to fix the counts.{" "}
                            <button
                              type="button"
                              onClick={() => setShowPinDialog(true)}
                              style={{
                                color: "var(--terra)",
                                textDecoration: "underline",
                                textUnderlineOffset: 2,
                                background: "none",
                                border: "none",
                                padding: "10px 0",
                                cursor: "pointer",
                                font: "inherit",
                              }}
                            >
                              Host? Unlock to fix.
                            </button>
                          </p>
                        )}
                      </div>
                    ) : everyoneEven ? (
                      <p style={{ marginTop: 12, fontSize: 16, color: "var(--ink)", lineHeight: 1.6 }}>
                        <span style={{ fontFamily: SERIF, fontStyle: "italic", fontSize: 24 }}>everyone&apos;s even.</span>{" "}
                        <span style={{ color: "var(--ink-soft)" }}>No payments needed.</span>{" "}
                        <span aria-hidden="true" style={{ fontFamily: SERIF, fontStyle: "italic", color: "var(--felt)" }}>
                          ♠
                        </span>
                      </p>
                    ) : (
                      <>
                        <div role="group" aria-label="Group payments" style={{ marginTop: 12, display: "flex" }}>
                          {(["payer", "receiver"] as const).map((option, index) => (
                            <button
                              key={option}
                              type="button"
                              aria-pressed={view === option}
                              onClick={() => setView(option)}
                              style={{
                                ...monoButton,
                                flex: "1 1 0",
                                padding: "0 14px",
                                border: "1px solid var(--rule-strong)",
                                borderLeft: index === 0 ? "1px solid var(--rule-strong)" : "none",
                                background: view === option ? "var(--ink)" : "transparent",
                                color: view === option ? "var(--bg)" : "var(--ink-soft)",
                              }}
                              className="lg:flex-none"
                            >
                              by {option}
                            </button>
                          ))}
                        </div>

                        <AnimatePresence mode="wait" initial={false}>
                          {view === "payer" ? (
                            <motion.div
                              key="payer"
                              variants={settleVariants}
                              initial="hidden"
                              animate="visible"
                              exit="exit"
                              style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 14 }}
                            >
                              {byPayer.map((payer) => (
                                <div key={payer.id}>
                                  <p style={{ ...monoLabel, marginBottom: 6 }}>{payer.name} pays.</p>
                                  <ul style={{ display: "flex", flexDirection: "column", gap: 6, listStyle: "none", margin: 0, padding: 0 }}>
                                    {payer.payments.map((payment) => (
                                      <PaymentRow key={payment.id} name={payment.name} amount={payment.amount} direction="to" />
                                    ))}
                                  </ul>
                                </div>
                              ))}
                            </motion.div>
                          ) : (
                            <motion.div
                              key="receiver"
                              variants={settleVariants}
                              initial="hidden"
                              animate="visible"
                              exit="exit"
                              style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 14 }}
                            >
                              {byReceiver.map((receiver) => (
                                <div key={receiver.id}>
                                  <p style={{ ...monoLabel, marginBottom: 6 }}>{receiver.name} receives.</p>
                                  <ul style={{ display: "flex", flexDirection: "column", gap: 6, listStyle: "none", margin: 0, padding: 0 }}>
                                    {receiver.receipts.map((receipt) => (
                                      <PaymentRow key={receipt.id} name={receipt.name} amount={receipt.amount} direction="from" />
                                    ))}
                                  </ul>
                                </div>
                              ))}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </>
                    )}

                    {/* Share — only when the books balance */}
                    {settlements !== null ? (
                      <div style={{ marginTop: 18 }}>
                        <button
                          type="button"
                          onClick={handleShare}
                          style={{ ...monoButton, padding: "0 18px", border: "1px solid var(--felt)", color: "var(--felt)" }}
                          className="w-full sm:w-auto hover:bg-[var(--felt)] hover:text-[var(--bg)]"
                        >
                          {shareState === "shared"
                            ? "shared."
                            : shareState === "copied"
                              ? "copied — paste it in the group."
                              : "share settlements."}
                        </button>
                        <p className="sr-only" role="status" aria-live="polite">
                          {shareState === "shared" ? "Shared." : shareState === "copied" ? "Settlements copied." : ""}
                        </p>
                        {shareState === "failed" ? (
                          <CopyFallback label="settlements" text={shareText} multiline onDismiss={() => setShareState("idle")} />
                        ) : null}
                      </div>
                    ) : null}
                  </section>

                  {/* ── The Standing ── */}
                  <section
                    aria-labelledby="standing-heading"
                    style={{ borderTop: "1px solid var(--rule)", paddingTop: 24 }}
                    className="lg:col-start-1 lg:row-start-1 lg:border-t-0 lg:pt-0"
                  >
                    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 12 }}>
                      <Eyebrow as="h2" id="standing-heading" soft>
                        the standing.
                      </Eyebrow>
                      <span style={monoLabel}>{plural(sortedPlayers.length, "player")}</span>
                    </div>

                    <motion.ul
                      variants={containerVariants}
                      initial="hidden"
                      animate="visible"
                      style={{ display: "flex", flexDirection: "column", gap: 10, listStyle: "none", margin: 0, padding: 0 }}
                    >
                      {sortedPlayers.map((player) => {
                        const pill = pillMap.get(player.id);
                        const hasCount = player.final_chips !== null;
                        const resultColor = !hasCount
                          ? "var(--ink-mute)"
                          : player.net > 0
                            ? "var(--pos)"
                            : player.net < 0
                              ? "var(--neg)"
                              : "var(--ink-mute)";

                        return (
                          <motion.li
                            key={player.id}
                            variants={rowVariants}
                            whileHover={{ y: -2, transition: { duration: 0.15 } }}
                            style={{ display: "flex", border: "1px solid var(--rule)", background: "var(--bg-card)", overflow: "hidden" }}
                          >
                            {/* Colored left accent bar */}
                            <div aria-hidden="true" style={{ width: 4, flexShrink: 0, background: resultColor }} />

                            <div style={{ flex: 1, minWidth: 0, padding: "14px 16px" }}>
                              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                    <p
                                      style={{
                                        fontFamily: SERIF,
                                        fontStyle: "italic",
                                        fontSize: 24,
                                        fontWeight: 400,
                                        lineHeight: 1.05,
                                        color: "var(--ink)",
                                        margin: 0,
                                        overflowWrap: "anywhere",
                                      }}
                                    >
                                      {player.name}
                                    </p>
                                    {pill ? <StatusPill pill={pill} /> : null}
                                  </div>

                                  <p className="tnum" style={{ ...monoLabel, letterSpacing: "0.12em", margin: "8px 0 0", lineHeight: 1.6 }}>
                                    {player.total_buy_ins}× buy-in · in {formatCurrency(player.inFor)} · chips{" "}
                                    {hasCount ? formatCurrency(player.final_chips as number) : "—"}
                                  </p>
                                </div>

                                <div style={{ flexShrink: 0, textAlign: "right" }}>
                                  <p
                                    className="tnum"
                                    style={{
                                      fontFamily: MONO,
                                      fontSize: "clamp(18px, 5vw, 22px)",
                                      fontWeight: 500,
                                      lineHeight: 1,
                                      margin: 0,
                                      color: resultColor,
                                    }}
                                  >
                                    {hasCount ? formatPnL(player.net) : "—"}
                                  </p>
                                  <p style={{ ...monoLabel, fontSize: 9, margin: "4px 0 0" }}>net p&amp;l</p>
                                </div>
                              </div>
                            </div>
                          </motion.li>
                        );
                      })}
                    </motion.ul>

                    <div style={{ marginTop: 14, display: "flex", justifyContent: "flex-end" }}>
                      {host.isHost ? (
                        <Link
                          href={fixCountsHref}
                          style={{
                            ...monoButton,
                            border: "1px solid var(--rule-strong)",
                            color: "var(--ink-soft)",
                            textDecoration: "none",
                          }}
                          className="hover:border-[var(--ink)] hover:text-[var(--ink)]"
                        >
                          edit values
                        </Link>
                      ) : host.access.mode === "viewer" ? (
                        <button
                          type="button"
                          onClick={() => setShowPinDialog(true)}
                          style={{ ...monoButton, border: "1px solid var(--rule)", color: "var(--ink-mute)" }}
                          className="hover:border-[var(--ink)] hover:text-[var(--ink)]"
                        >
                          view only · host unlock
                        </button>
                      ) : null}
                    </div>
                  </section>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
}
