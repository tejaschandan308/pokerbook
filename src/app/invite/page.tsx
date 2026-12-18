"use client";
import { useEffect, useState } from "react";
import { Nav } from "@/components/desk";
import { supabase } from "@/lib/supabase";

type Preview = { id: string; name: string; host: string };
const key = "pokerbook.invite";
const invalid = "This link is invalid, expired or revoked. Ask the host for a new one.";
const destination = "/account?next=invite";

export default function Invite() {
  const [mode, setMode] = useState<"loading" | "guest" | "ready" | "error">("loading");
  const [preview, setPreview] = useState<Preview>();
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      const code = location.hash.slice(1);
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(code)) throw Error(invalid);
      setToken(code);
      if (!supabase) throw Error("Sign-in is unavailable.");
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!active) return;
      if (!session) {
        setMode("guest");
        return;
      }
      const { data, error } = await supabase.rpc("pb_invite_link", {
        p_action: "preview",
        p_token: code,
      });
      if (error)
        throw Error(
          error.message === "Invite unavailable"
            ? invalid
            : "Couldn’t check this invitation. Please refresh.",
        );
      const home = await supabase.rpc("pb_clubs_home");
      if (!active) return;
      if (home.error) throw Error("Couldn’t load your profile. Please refresh.");
      if (!home.data) {
        sessionStorage.setItem(key, code);
        location.replace(destination + "#login");
        return;
      }
      sessionStorage.removeItem(key);
      if (
        home.data.clubs.some((c: { id: string; accepted: boolean }) => c.id === data.id && c.accepted)
      ) {
        location.replace("/clubs?club=" + data.id);
        return;
      }
      setPreview(data);
      setMode("ready");
    }
    void load().catch((e) => {
      if (active) {
        setError(e instanceof Error ? e.message : invalid);
        setMode("error");
      }
    });
    return () => {
      active = false;
    };
  }, []);
  async function proceed() {
    setBusy(true);
    setError("");
    try {
      if (mode === "guest") {
        sessionStorage.setItem(key, token);
        const { error } = await supabase!.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: location.origin + destination },
        });
        if (error) throw error;
        return;
      }
      const { data, error } = await supabase!.rpc("pb_invite_link", {
        p_action: "join",
        p_token: token,
      });
      if (error) throw error;
      location.replace("/clubs?club=" + data.id);
    } catch (e) {
      setBusy(false);
      if (e && typeof e === "object" && "message" in e && e.message === "Invite unavailable") {
        setMode("error");
        setError(invalid);
      } else setError("Couldn’t continue. Open this link in your browser and try again.");
    }
  }
  return (
    <main className="desk ledger ledgerSecondary">
      <Nav />
      <div className="wrap">
        <section className="pageBand">
          <div>
            <small>Private club invitation</small>
            <h1 style={{ overflowWrap: "anywhere" }}>{preview?.name ?? "Join a poker club"}</h1>
            {mode === "loading" && <p>Checking invitation…</p>}
            {mode === "guest" && (
              <p>
                Sign in to see the club and confirm you want to join. New players will choose a handle
                first.
              </p>
            )}
            {mode === "ready" && (
              <p>Hosted by @{preview?.host}. Club members can see your handle and club results.</p>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
          {mode === "error" ? (
            <a className="solid" href="/clubs">
              My clubs →
            </a>
          ) : (
            mode !== "loading" && (
              <button className="solid" disabled={busy} onClick={proceed}>
                {busy ? "Opening…" : mode === "guest" ? "Continue with Google" : "Join club"}
              </button>
            )
          )}
        </section>
      </div>
    </main>
  );
}
