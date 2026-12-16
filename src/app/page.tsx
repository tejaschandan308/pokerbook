"use client";

import Link from "next/link";
import { useState } from "react";
import { Artwork, Log, Nav } from "@/components/desk";
import { supabase } from "@/lib/supabase";

export default function Home(){
  const [notice,setNotice]=useState("");
  return <main className="desk">
    <Nav/>
    <div className="wrap">
      <section className="feltBanner">
        <Artwork/>
        <div className="copy">
          <small>HOME GAME LEDGER</small>
          <h1>Run the table.</h1>
          <p>Track buy-ins, count chips and settle up with friends.</p>
          <Link href="/new" className="solid">＋ New session</Link>
          <a className="joinLink" href="#code" onClick={()=>document.getElementById("code")?.focus()}>Join a game ↓</a>
        </div>
      </section>
      <section className="joinBar">
        <div><h2>Join a table</h2><p>Enter the 8-character code from your host.</p></div>
        <form onSubmit={async e=>{
          e.preventDefault();
          const code=String(new FormData(e.currentTarget).get("code"));
          setNotice("Checking table…");
          const result=await supabase?.from("sessions").select("id,status").eq("short_code",code).maybeSingle();
          if(!result||result.error)setNotice("Can’t reach the table service. Try again later.");
          else if(!result.data)setNotice("Table not found. Check uppercase and lowercase letters.");
          else location.assign("/session/"+result.data.id+(result.data.status==="ended"?"/summary":""));
        }}>
          <input id="code" name="code" aria-label="Session code" placeholder="Table code" required pattern="[A-Za-z0-9]{8}" maxLength={8} autoCapitalize="none"/>
          <button className="solid">Join →</button>
        </form>
        {notice&&<p role="status">{notice}</p>}
      </section>
      <Log compact/>
    </div>
  </main>
}
