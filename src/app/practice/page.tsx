"use client";

import { useState } from "react";
import { Nav } from "@/components/desk";

const hands = [
  [
    "A♠ A♥ 8♣ 8♦ 3♠",
    "K♣ Q♣",
    "K♦ J♥",
    "Split pot",
    "Both players use the two pairs on the board and a king. The queen and jack don’t play.",
  ],
  [
    "9♥ 8♥ 7♥ 2♣ 2♦",
    "A♥ K♥",
    "2♥ 9♣",
    "Right wins",
    "Twos full of nines beats an ace-high flush. Watch for full houses when the board pairs.",
  ],
  [
    "A♣ 2♠ 3♥ 4♦ K♣",
    "5♦ Q♠",
    "5♣ 6♣",
    "Right wins",
    "The ace can play low for a five-high straight. The second player makes a higher straight from two to six.",
  ],
  [
    "Q♦ J♦ 10♦ 2♠ 2♣",
    "A♦ K♦",
    "2♥ 2♦",
    "Left wins",
    "A royal flush is the highest straight flush. It beats four of a kind.",
  ],
];

const rankings = [
  ["Royal flush", "A K Q J 10 ♠"],
  ["Straight flush", "9 8 7 6 5 ♠"],
  ["Four of a kind", "K K K K 2"],
  ["Full house", "Q Q Q 8 8"],
  ["Flush", "A J 9 5 2 ♠"],
  ["Straight", "8 7 6 5 4"],
  ["Three of a kind", "7 7 7 A 3"],
  ["Two pair", "J J 4 4 A"],
  ["One pair", "9 9 K 5 3"],
  ["High card", "A Q 8 6 2"],
];

function Practice() {
  const [index, setIndex] = useState(0);
  const [pick, setPick] = useState("");
  const [board, left, right, winner, why] = hands[index];
  function cards(value: string) {
    return (
      <div className="deal">
        {value.split(" ").map((card) => (
          <span className={/[♥♦]/.test(card) ? "ruby" : ""} key={card}>
            {card.slice(0, -1)}
            <b>{card.slice(-1)}</b>
          </span>
        ))}
      </div>
    );
  }
  return (
    <section className="practice" id="practice">
      <div className="flex justify-between text-sm text-ink-soft">
        <span>Texas Hold’em</span>
        <span>
          {index + 1} / {hands.length}
        </span>
      </div>
      <h2>Who wins this hand?</h2>
      <p>Use the best five cards from the seven available to each player.</p>
      <div className="tabletop">
        {cards(board)}
        <div className="flex justify-around mt-6">
          {cards(left)}
          {cards(right)}
        </div>
      </div>
      <div aria-live="polite">
        {pick ? (
          <>
            <strong>
              {pick === winner ? "Correct" : "Try the next hand"} · {winner}
            </strong>
            <p>{why}</p>
            <button
              className="action mt-4"
              onClick={() => {
                setPick("");
                setIndex((index + 1) % hands.length);
              }}
            >
              {index === hands.length - 1 ? "Play again" : "Next hand"} →
            </button>
          </>
        ) : (
          <div className="flex gap-2">
            {["Left wins", "Split pot", "Right wins"].map((x) => (
              <button className="action flex-1" key={x} onClick={() => setPick(x)}>
                {x}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export default function Learn() {
  return (
    <main className="desk ledger ledgerSecondary">
      <Nav />
      <div className="wrap practiceRoom">
        <header className="pageBand">
          <div>
            <small>Practice</small>
            <h1>Hand reading</h1>
          </div>
        </header>
        <div className="practiceGrid">
          <Practice />
          <aside className="rankings">
            <h2>Hand rankings</h2>
            <p>Strongest to weakest</p>
            <ol>
              {rankings.map(([hand, example]) => (
                <li key={hand}>
                  <span>{hand}</span>
                  <b>{example}</b>
                </li>
              ))}
            </ol>
            <small>♠ marks hands that require all five cards in one suit.</small>
          </aside>
        </div>
      </div>
    </main>
  );
}
