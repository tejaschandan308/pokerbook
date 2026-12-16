"use client";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

type LinkInfo = { token: string; expires: string };

export function ShareLink({ club, name }: { club: string; name: string }) {
  const [link, setLink] = useState<LinkInfo | null>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    async function read() {
      const { data, error } = await supabase!.rpc("pb_invite_link", { p_club: club, p_action: "get" });
      if (!active) return;
      if (error) setMessage("Couldn’t load the current link. Try creating one to recover it.");
      setLink(error ? null : data);
    }
    void read();
    return () => {
      active = false;
    };
  }, [club]);
  async function change(action: "create" | "revoke") {
    if (
      action === "revoke" &&
      !confirm("Disable this link for everyone? Current members will keep access.")
    )
      return;
    setBusy(true);
    setMessage("");
    try {
      const { data, error } = await supabase!.rpc("pb_invite_link", { p_club: club, p_action: action });
      if (error) throw error;
      setLink(data);
      if (action === "revoke") setMessage("Invite link revoked.");
    } catch {
      setMessage("Couldn’t update the invite link. Please retry.");
    } finally {
      setBusy(false);
    }
  }
  const active = link && Date.parse(link.expires) > Date.now() ? link : null;
  const url = active ? location.origin + "/invite#" + active.token : "";
  return (
    <div className="clubShare">
      <p>
        Anyone with the link can sign in and join for seven days, even if it’s forwarded. Share it only
        with people you trust.
      </p>
      {active ? (
        <>
          <div className="clubActions">
            <a
              className="solid"
              target="_blank"
              rel="noopener noreferrer"
              href={
                "https://wa.me/?text=" + encodeURIComponent("Join " + name + " on Pokerbook\n" + url)
              }
            >
              Share on WhatsApp ↗
            </a>
            <button
              type="button"
              className="outlineBtn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(url);
                  setMessage("Link copied.");
                } catch {
                  setMessage(url);
                }
              }}
            >
              Copy link
            </button>
          </div>
          <p>
            Expires{" "}
            {new Date(active.expires).toLocaleString("en-IN", {
              dateStyle: "medium",
              timeStyle: "short",
            })}{" "}
            ·{" "}
            <button type="button" disabled={busy} onClick={() => change("revoke")}>
              Revoke link
            </button>
          </p>
        </>
      ) : (
        <button
          type="button"
          className="solid"
          disabled={busy || link === undefined}
          onClick={() => change("create")}
        >
          {busy ? "Creating…" : "Create invite link"}
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
