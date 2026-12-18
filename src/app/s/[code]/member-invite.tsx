"use client";
import { useEffect, useState } from "react";
import { Nav } from "@/components/desk";
import { supabase } from "@/lib/supabase";

export default function MemberInvite({ code }: { code: string }) {
  const [message, setMessage] = useState("Checking your membership…");
  useEffect(() => {
    let active = true;
    async function check() {
      if (supabase && (await supabase.auth.getSession()).data.session) {
        const { data, error } = await supabase
          .from("sessions")
          .select("id,status")
          .eq("short_code", code)
          .maybeSingle();
        if (!active) return;
        if (data) {
          location.replace("/session/" + data.id + (data.status === "ended" ? "/summary" : ""));
          return;
        }
        if (error) {
          setMessage("Couldn’t reach this table. Please refresh.");
          return;
        }
      }
      if (active) setMessage("Table unavailable. Check the link or sign in with your club account.");
    }
    void check();
    return () => {
      active = false;
    };
  }, [code]);
  return (
    <main className="desk ledger ledgerSecondary">
      <Nav />
      <div className="wrap pageBand">
        <div>
          <small>Table invite</small>
          <h1>{message}</h1>
        </div>
        <a className="solid" href="/clubs">
          My clubs →
        </a>
      </div>
    </main>
  );
}
