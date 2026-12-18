"use client";

import Link from "next/link";
import { useState } from "react";

import { LiveFelt } from "@/components/live-felt";

const example = ["Ari", "Bea", "Cam", "Dev", "Mina"].map((name, i) => ({
  id: name,
  name,
  total_buy_ins: i === 0 ? 2 : 1,
}));

export default function TablePreview() {
  const [players, setPlayers] = useState(example);
  return (
    <main className="tableFloor">
      <div className="floorWrap">
        <div className="floorNav">
          <Link href="/">‹ Home</Link>
          <button type="button" onClick={() => setPlayers(example)}>Reset demo</button>
        </div>
        <header className="floorHeader">
          <h1>Friday night</h1>
          <p><span>Demo · changes aren&apos;t saved</span><span aria-hidden="true">·</span><span>₹100 buy-in</span></p>
        </header>
        <LiveFelt players={players} buyIn={100} canEdit
          onAdjust={(player, delta) => setPlayers((current) => current.map((seat) =>
            seat.id === player.id ? { ...seat, total_buy_ins: Math.max(1, seat.total_buy_ins + delta) } : seat
          ))} />
      </div>
    </main>
  );
}
