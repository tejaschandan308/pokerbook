"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { plural } from "@/lib/format";

export type Club = { id: string; name: string; owner: string | null; accepted: boolean };
export type ClubHome = { handle: string; clubs: Club[]; friends: string[] };

type Activity = {
  members: unknown[];
  series: { due: string }[];
  games: { date: string; status: string }[];
};

function describe(info: Activity) {
  const count = plural(info.members.length, "member");
  if (info.games.some((g) => g.status === "active")) return count + " · Playing now";
  const next = info.series.map((e) => e.due).filter(due => Date.parse(due) >= Date.now()).sort()[0];
  const date = next || info.games[0]?.date;
  if (!date) return count;
  return (
    count +
    (next ? " · Next " : " · Last played ") +
    new Date(date).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      ...(next ? { hour: "numeric", minute: "2-digit" } : {}),
    }) + (next ? " IST" : "")
  );
}

export function ClubPreview({ club, handle }: { club: Club; handle: string }) {
  const [activity, setActivity] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void supabase
      ?.rpc("pb_club_details", { p_club: club.id })
      .abortSignal(controller.signal)
      .then(({ data }) => {
        if (data?.members && !controller.signal.aborted) setActivity(describe(data));
      });
    return () => controller.abort();
  }, [club.id]);
  return (
    <a className="clubPreview" href={"/clubs?club=" + encodeURIComponent(club.id)}>
      <span className="monogram" aria-hidden="true">
        {club.name.slice(0, 1).toUpperCase()}
      </span>
      <span>
        <strong>{club.name}</strong>{" "}
        <span className="roleBadge">{handle === club.owner ? "Owner" : "Member"}</span>
        {activity && <small>{activity}</small>}
      </span>
      <b>Open →</b>
    </a>
  );
}
