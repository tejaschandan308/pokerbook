"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Dialog, DialogActions } from "./dialog";
import { MONO, actionButton } from "./styles";

export type UnlockResult = "ok" | "wrong" | "error";

type PinDialogProps = {
  open: boolean;
  onClose: () => void;
  onUnlock: (pin: string) => Promise<UnlockResult>;
  description?: string;
};

export function PinDialog({ open, onClose, onUnlock, description }: PinDialogProps) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!open) {
      setPin("");
      setError("");
      setBusy(false);
    }
  }, [open]);

  async function submit() {
    if (busy || pin.length !== 4) return;
    setBusy(true);
    setError("");
    const result = await onUnlock(pin);
    setBusy(false);
    if (result === "ok") return;
    setError(result === "wrong" ? "That PIN didn't match. Try again." : "Couldn't check the PIN. Check your connection and try again.");
    setPin("");
    inputRef.current?.focus();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      eyebrow="host PIN"
      title="Unlock to edit"
      description={description ?? "Enter the 4-digit host PIN. Without it you can still follow the table."}
      initialFocusRef={inputRef}
      dismissible={!busy}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          4-digit host PIN
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          pattern="[0-9]*"
          value={pin}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setPin(event.target.value.replace(/\D/g, "").slice(0, 4));
            setError("");
          }}
          placeholder="----"
          style={{
            marginTop: 16,
            height: 56,
            width: "100%",
            border: `1px solid ${error ? "var(--terra)" : "var(--rule)"}`,
            background: "var(--bg-elev)",
            padding: "0 12px",
            textAlign: "center",
            fontFamily: MONO,
            fontSize: 28,
            letterSpacing: "0.5em",
            color: "var(--ink)",
            outline: "none",
            transition: "border-color 0.15s ease",
          }}
          className="focus:border-[var(--terra)]"
        />
        {error ? (
          <p id={errorId} role="alert" style={{ marginTop: 8, fontSize: 13, color: "var(--terra)" }}>
            {error}
          </p>
        ) : null}
        <DialogActions>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            style={{ ...actionButton, flex: 1, border: "1px solid var(--rule)", color: "var(--ink-soft)" }}
            className="hover:border-[var(--terra)] hover:text-[var(--ink)] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={pin.length !== 4 || busy}
            style={{ ...actionButton, flex: 1, border: "1px solid var(--ink)", background: "var(--ink)", color: "var(--bg)" }}
            className="enabled:hover:bg-[var(--terra)] enabled:hover:border-[var(--terra)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "checking..." : "Unlock"}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
