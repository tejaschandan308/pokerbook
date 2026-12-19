"use client";

import { useState } from "react";
import { formatCurrency, formatPnL, plural } from "@/lib/format";
import { playerStats } from "@/lib/player-stats";

const labels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function Performance({
  stats,
  selected,
  onSelect,
}: {
  stats: ReturnType<typeof playerStats>;
  selected: string | null;
  onSelect: (key: string | null) => void;
}) {
  const years = Array.from(new Set(Array.from(stats.months.keys(), (key) => key.slice(0, 4))))
    .sort()
    .reverse();
  const [choice, setChoice] = useState("");
  const year = years.includes(choice) ? choice : years[0];
  const months = labels.map((label, index) => {
    const key = year + "-" + String(index + 1).padStart(2, "0");
    const { net, count } = stats.months.get(key) ?? { count: 0, net: 0 };
    return { key, label, net, count };
  });
  const max = Math.max(...months.map((m) => Math.abs(m.net)), 1);
  const current = months.find((m) => m.key === selected);
  const total = months.reduce((sum, m) => sum + m.net, 0);
  const amount = (n: number | null) => (n === null ? "—" : formatCurrency(n));
  return (
    <>
      <dl className="keyFigures">
        <div>
          <dt>Biggest win</dt>
          <dd>{stats.biggestWin === null ? "No wins yet" : amount(stats.biggestWin)}</dd>
        </div>
        <div>
          <dt>Average buy-in</dt>
          <dd>{amount(stats.averageBuyIn)}</dd>
        </div>
        <div>
          <dt>Per game invested</dt>
          <dd>{amount(stats.averagePerGame)}</dd>
        </div>
        <div>
          <dt>ROI</dt>
          <dd style={{ color: stats.roi !== null && stats.roi < 0 ? "var(--neg)" : undefined }}>
            {stats.roi === null ? "N/A" : stats.roi.toFixed(1) + "%"}
          </dd>
        </div>
      </dl>
      <details className="statsHelp">
        <summary>How these stats work</summary>
        <p>
          Only completed games linked to your account count. Biggest win is the highest positive net from
          one game. Average buy-in counts each rebuy separately. Investment per game includes all rebuys.
        </p>
        <p>
          Total invested: {formatCurrency(stats.invested)}. ROI is net profit divided by total invested.
          A win means finishing above break-even.
        </p>
      </details>
      {year && (
        <section className="monthly">
          <div className="monthHeading">
            <h2>Monthly profit &amp; loss</h2>
            <select
              aria-label="Chart year"
              value={year}
              onChange={(e) => {
                setChoice(e.target.value);
                onSelect(null);
              }}
            >
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </div>
          <div className="monthReadout" aria-live="polite">
            <strong>{formatPnL(current?.net ?? total)}</strong>
            <span>
              {current
                ? current.label + " " + year + " · " + plural(current.count, "game")
                : year + " total"}
            </span>
            {current && <button onClick={() => onSelect(null)}>Show all games</button>}
          </div>
          <div className="plot" role="group" aria-label="Monthly net results in rupees">
            {months.map(({ key, label, net, count }) => {
              const detail =
                label +
                " " +
                year +
                " · " +
                (count ? formatPnL(net) + " · " + plural(count, "game") : "No games");
              return (
                <button
                  key={key}
                  title={detail}
                  aria-label={detail}
                  aria-pressed={selected === key}
                  disabled={!count}
                  onClick={() => onSelect(selected === key ? null : key)}
                >
                  <span className="barTrack">
                    <span
                      className={net < 0 ? "lossBar" : "winBar"}
                      style={{ height: count ? `max(3px,${(Math.abs(net) * 47) / max}%)` : 0 }}
                    />
                  </span>
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
          <p>Choose a month to filter game history. Games use their finish date in India time.</p>
        </section>
      )}
    </>
  );
}
