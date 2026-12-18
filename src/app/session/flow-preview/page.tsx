"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { LiveFelt } from "@/components/live-felt";
import { PlayerAvatar } from "@/components/ui/avatar";
import { parseChipValue, summarizeCounts } from "@/lib/final-count";
import { formatCurrency, formatPnL, plural } from "@/lib/format";
import { computeSettlements } from "@/lib/settlements";

const original = ["Ari", "Bea", "Cam"].map((name) => ({ id: name, name, total_buy_ins: 1 }));
const stages = ["Set the table", "Friday night", "Final count", "Settle up"] as const;
type Step = 0 | 1 | 2 | 3;

export default function FlowPreview() {
  const [step, setStep] = useState<Step>(0);
  const [players, setPlayers] = useState(original);
  const [buyIn, setBuyIn] = useState(100);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (step !== 0) heading.current?.focus();
  }, [step]);

  const rows = players.map((p) => ({
    id: p.id, name: p.name, buyIns: p.total_buy_ins, finalChips: counts[p.id] ?? "",
  }));
  const { tableBank, totalChips, delta, missingNames, invalidNames } = summarizeCounts(rows, buyIn);
  const balances = rows.map((p) => ({
    playerId: p.id, name: p.name, netPnL: (parseChipValue(p.finalChips) ?? 0) - p.buyIns * buyIn,
  }));
  const payments = step === 3 && delta === 0 ? computeSettlements(balances) : [];
  const completed = rows.length - missingNames.length - invalidNames.length;

  function reset() {
    setStep(0); setCounts({}); setBuyIn(100); setPlayers(original);
  }

  function sampleCounts() {
    const transfer = Math.round(buyIn * 0.6);
    setCounts(Object.fromEntries(rows.map((p, i) => [p.id, String(p.buyIns * buyIn + (i === 0 ? transfer : i === 1 ? -transfer : 0))])));
  }

  return (
    <main className="tableFloor">
      <div className="floorWrap">
        <nav className="floorNav" aria-label="Demo">
          {step > 0 ? <button type="button" onClick={() => setStep((step - 1) as Step)}>‹ Back</button> : <Link href="/">‹ Home</Link>}
          <button type="button" onClick={reset}>Reset demo</button>
        </nav>
        <header className="floorHeader">
          <p className="flowDemoStep">Sample game · {step + 1} of 4</p>
          <h1 tabIndex={-1} ref={heading}>{stages[step]}</h1>
          <p>{["Choose a buy-in and open a fictional table.", `${formatCurrency(buyIn)} buy-in · nothing is saved`, "Enter a count for each player, including zero.", "These are sample amounts. No payments are sent."][step]}</p>
        </header>
        {step === 0 && (
          <>
            <section className="flowDemoCard">
              <h2>Players</h2>
              <ul className="flowDemoPlayers">
                {players.map((p) => <li key={p.id}><PlayerAvatar name={p.name}/>{p.name}</li>)}
              </ul>
            </section>
            <section className="flowDemoCard">
              <h2>Buy-in per player</h2>
              <div role="group" aria-label="Buy-in amount" className="flowDemoChoices">
                {[100, 200, 500].map((amount) => (
                  <button key={amount} type="button" aria-pressed={buyIn === amount} onClick={() => setBuyIn(amount)}>
                    {formatCurrency(amount)}
                  </button>
                ))}
              </div>
              <p className="flowDemoBank">Starting bank <strong>{formatCurrency(tableBank)}</strong></p>
              <button type="button" className="floorPrimary" onClick={() => setStep(1)}>Start sample game</button>
            </section>
          </>
        )}
        {step === 1 && (
          <>
            <LiveFelt players={players} buyIn={buyIn} canEdit
              onAdjust={(player, delta) => setPlayers((current) => current.map((p) => p.id === player.id
                ? { ...p, total_buy_ins: Math.max(1, p.total_buy_ins + delta) } : p))} />
            <div className="floorFinish">
              <button className="floorSecondary" type="button" onClick={() => setStep(2)}>End session</button>
            </div>
          </>
        )}
        {step === 2 && (
          <form onSubmit={(event) => { event.preventDefault(); if (delta === 0) setStep(3); }} className="flowDemoCard">
            <p className="flowDemoBank">Table bank <strong>{formatCurrency(tableBank)}</strong></p>
            <div className="flowDemoRow">
              <h2>Chip counts</h2>
              <button type="button" className="floorSecondary" onClick={sampleCounts}>Use sample counts</button>
            </div>
            <progress className="flowDemoProgress" aria-label="Completed chip counts" value={completed} max={rows.length}/>
            {rows.map((p) => (
              <label key={p.id} className="flowDemoRow flowDemoCount">
                <span><strong>{p.name}</strong><small>{formatCurrency(p.buyIns * buyIn)} bought in</small></span>
                <input type="text" inputMode="numeric" maxLength={9} placeholder="0" aria-label={p.name + " final chips"}
                  aria-invalid={invalidNames.includes(p.name) || undefined} value={p.finalChips}
                  onChange={(e) => setCounts((prev) => ({ ...prev, [p.id]: e.target.value }))}/>
              </label>
            ))}
            <p aria-live="polite" className="flowDemoCountStatus">
              {delta === null ? plural(completed, "count") + ` complete of ${rows.length}`
                : delta === 0 ? `✓ Counts match · ${formatCurrency(totalChips ?? 0)}`
                : `${delta < 0 ? "Short" : "Over"} by ${formatCurrency(Math.abs(delta))}`}
            </p>
            <button className="floorPrimary" type="submit" disabled={delta !== 0}>See settlements</button>
          </form>
        )}
        {step === 3 && (
          <>
            <section className="flowDemoCard flowDemoPayments" aria-label="Payments">
              <h2>Who pays whom</h2>
              {payments.length ? <ul>
                {payments.map((p) => <li className="flowDemoRow" key={p.fromPlayerId + p.toPlayerId}>
                  <span><strong>{p.fromName}</strong> pays <strong>{p.toName}</strong></span>
                  <strong>{formatCurrency(p.amount)}</strong>
                </li>)}
              </ul> : <p>No payments needed.</p>}
            </section>
            <section className="flowDemoCard" aria-label="Results">
              <h2>Results</h2>
              <ul>
                {balances.map((p) => <li className="flowDemoRow" key={p.playerId}><span>{p.name}</span><strong>{formatPnL(p.netPnL)}</strong></li>)}
              </ul>
            </section>
          </>
        )}
      </div>
    </main>
  );
}
