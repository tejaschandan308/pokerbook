"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { formatPnL, formatCurrency, plural } from "@/lib/format";
import { supabase } from "@/lib/supabase";

export function Nav(){
  const path=usePathname();
  const [signed,setSigned]=useState(false);
  useEffect(()=>{
    const listener=supabase?.auth.onAuthStateChange((_,session)=>setSigned(!!session));
    return ()=>listener?.data.subscription.unsubscribe();
  },[]);
  return <nav className="deskNav">
    <Link className="brand" href="/"><span>♠</span> Pokerbook</Link>
    <div>{[["/","Home"],["/account","My games"],["/clubs","Clubs"],["/practice","Practice"]].map(([url,label])=>
      <Link key={url} href={url} aria-current={path===url?"page":undefined}>{label}</Link>)}</div>
    <Link className="sign" href="/account#login">{signed?"Account":"Sign in"} ↗</Link>
  </nav>
}

export function Artwork(){
  return <div className="art" aria-hidden="true">
    {["♥","♠"].map(s=><div key={s} className="ace"><b>A<br/>{s}</b><span>{s}</span><b>A<br/>{s}</b></div>)}
    <div className="chip"><span>♠</span></div><div className="chip gold"><span>♣</span></div>
  </div>
}

type Result={id:string;name:string;date:string;paid:number;out:number};
const key="pokerbook.results.v1";
function today(){
  const now=new Date();
  return new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
}
export function Log({compact=false}:{compact?:boolean}){
  const [rows,setRows]=useState<Result[]>([]);
  const [open,setOpen]=useState(false);
  const [blocked,setBlocked]=useState(false);
  useEffect(()=>{
    function read(){
      try{setRows(JSON.parse(localStorage.getItem(key)??"[]"))}catch{setBlocked(true)}
    }
    read();
    window.addEventListener("storage",read);
    return ()=>window.removeEventListener("storage",read);
  },[]);
  function save(next:Result[]){
    try{
      localStorage.setItem(key,JSON.stringify(next));
      setRows(next);
      setOpen(false);
    }catch{setBlocked(true)}
  }
  return <section className="log">
    <div className="logHead"><h2>{compact?"Recent results":"My games"}</h2>
      <button className="outlineBtn" onClick={()=>setOpen(!open)}>{open?"Cancel":"+ Log result"}</button></div>
    <p>Saved only in this browser. Anyone using this browser profile can see these entries.</p>
    {blocked&&<p role="alert">Storage unavailable. Your changes couldn’t be saved.</p>}
    {open&&<form className="record" onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget);
      save([{id:crypto.randomUUID(),name:String(data.get("name")).trim()||"Home game",date:String(data.get("date")),paid:Number(data.get("paid")),out:Number(data.get("out"))},...rows].sort((a,b)=>b.date.localeCompare(a.date)));
    }}>
      <label>Game<input name="name" placeholder="Friday night" maxLength={60}/></label>
      <label>Date<input type="date" required name="date" defaultValue={today()} max={today()}/></label>
      <label>Total buy-in (₹)<input required name="paid" type="number" min="1" max="999999999"/></label>
      <label>Cash-out (₹)<input required name="out" type="number" min="0" max="999999999"/></label>
      <button className="solid">Save result</button>
    </form>}
    {rows.length>0?<div className="book">
      <div className="totals"><span>{plural(rows.length,"game")}</span><span>{plural(rows.filter(r=>r.out>r.paid).length,"win")}</span><strong>Net {formatPnL(rows.reduce((n,r)=>n+r.out-r.paid,0))}</strong></div>
      {rows.slice(0,compact?3:undefined).map(r=><div className="line" key={r.id}>
        <div>{r.name}<small>{r.date} · In {formatCurrency(r.paid)} · Out {formatCurrency(r.out)}</small></div>
        <strong style={{color:r.out<r.paid?"#b33424":"#066746"}}>{formatPnL(r.out-r.paid)}</strong>
        {!compact&&<button onClick={()=>{if(confirm("Remove this local result?"))save(rows.filter(x=>x.id!==r.id))}}>Remove</button>}
      </div>)}
      {compact&&<Link href="/account">View all games →</Link>}
    </div>:!open&&<div className="emptyBook"><span aria-hidden="true">♧</span><div><strong>No games logged yet</strong><small>Add a buy-in and cash-out to track your wins and losses.</small></div></div>}
  </section>
}
