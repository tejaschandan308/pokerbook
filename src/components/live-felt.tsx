"use client";

import { useId, useState, type CSSProperties } from "react";

import { formatCurrency, plural } from "@/lib/format";
import { PlayerAvatar } from "@/components/ui/avatar";

type Seat = { id: string; name: string; total_buy_ins: number };
type Spot = readonly [left: number, top: number];
const spots: Readonly<Record<number, readonly Spot[]>> = {
  1: [[50, 8]],
  2: [[50, 8], [50, 91]],
  3: [[50, 8], [82, 78], [18, 78]],
  4: [[50, 8], [86, 44], [50, 91], [14, 44]],
  5: [[50, 8], [86, 41], [76, 86], [24, 86], [14, 41]],
  6: [[30, 10], [70, 10], [86, 48], [70, 86], [30, 86], [14, 48]],
};

type Props<T extends Seat> = {
  players: readonly T[];
  buyIn: number;
  canEdit: boolean;
  pending?: Readonly<Partial<Record<string, 1 | -1>>>;
  errors?: Readonly<Partial<Record<string, string>>>;
  onAdjust: (player: T, delta: 1 | -1) => void;
  onRemove?: (player: T) => void;
};

export function LiveFelt<T extends Seat>({
  players, buyIn, canEdit, pending, errors, onAdjust, onRemove,
}: Props<T>) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = canEdit ? players.find((player) => player.id === selectedId) : undefined;
  const selectedPending = selected ? pending?.[selected.id] : undefined;
  const selectedError = selected ? errors?.[selected.id] : undefined;
  const errorId = useId();
  const position = spots[players.length];
  const isScoreboard = !position && players.length > 0;
  const total = players.reduce((sum, player) => sum + player.total_buy_ins, 0);

  return (
    <section aria-label="Live table" className="tableInteraction">
      <div className={isScoreboard ? "floorRoster" : "floorFelt"}>
        <div className="floorBank" role="group" aria-label="Table bank">
          <span className="floorChips" aria-hidden="true"><i/><i/><i/></span>
          <span className="floorLabel">Total buy-ins</span>
          <strong className="tnum">{formatCurrency(buyIn * total)}</strong>
          <small>{plural(total, "buy-in")}</small>
        </div>
        {players.map((player, index) => {
          const spot = position?.[index];
          const amount = formatCurrency(player.total_buy_ins * buyIn);
          const busy = pending?.[player.id] !== undefined;
          const name = player.name + ", " + plural(player.total_buy_ins, "buy-in");
          const identity = (
            <>
              <span className="floorSeatName"><PlayerAvatar name={player.name}/><span>{player.name}</span></span>
              <span className="floorSeatAmount" key={player.total_buy_ins}>{amount}</span>
              <span className="sr-only tnum">{player.total_buy_ins}</span>
              {errors?.[player.id] && <span className="floorSeatError">Not saved</span>}
            </>
          );
          return (
            <article key={player.id} className="floorPosition" aria-label={name} aria-busy={busy || undefined}
              style={spot ? { "--seat-x": spot[0] + "%", "--seat-y": spot[1] + "%" } as CSSProperties : undefined}>
              {canEdit ? (
                <button type="button" className="floorSeat floorSeatButton"
                  aria-label={`Select ${player.name} (${amount})`}
                  title={player.name} aria-pressed={selected?.id === player.id}
                  onClick={() => setSelectedId(player.id)}>
                  {identity}
                </button>
              ) : <div className="floorSeat" title={player.name}>{identity}</div>}
            </article>
          );
        })}
      </div>

      {canEdit ? (
        <div className="floorAction" role="group" aria-label="Buy-in controls" aria-busy={selectedPending !== undefined || undefined}>
          {selected ? (
            <>
              <div className="floorSelection" aria-live="polite" aria-atomic="true">
                <PlayerAvatar name={selected.name}/>
                <div>
                  <strong>{selected.name}</strong>
                  <span>{formatCurrency(selected.total_buy_ins * buyIn)} recorded</span>
                </div>
              </div>
              <button type="button" className="floorPrimary" disabled={selectedPending !== undefined}
                aria-label={"Add one buy-in for " + selected.name}
                aria-describedby={selectedError ? errorId : undefined}
                onClick={() => onAdjust(selected, 1)}>
                {selectedPending === 1 ? "Saving…" : `+ Record ${formatCurrency(buyIn)} buy-in`}
              </button>
              <div className="floorCorrections">
                <button type="button" onClick={() => onAdjust(selected, -1)}
                  disabled={selectedPending !== undefined || selected.total_buy_ins <= 1}
                  aria-label={"Subtract one buy-in from " + selected.name}
                  title={selected.total_buy_ins <= 1 ? "Minimum is one buy-in" : undefined}>
                  {selectedPending === -1 ? "Saving…" : "Subtract one"}
                </button>
                {onRemove && (
                  <button type="button" onClick={() => onRemove(selected)} disabled={selectedPending !== undefined}
                    aria-label={"Remove " + selected.name}>
                    Remove player
                  </button>
                )}
              </div>
              {selectedError && <p className="floorError" id={errorId} role="alert">{selectedError}</p>}
            </>
          ) : (
            <p className="floorHint">
              {players.length > 0 ? "Tap a player to record a buy-in." : "Add a player to start recording buy-ins."}
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}
