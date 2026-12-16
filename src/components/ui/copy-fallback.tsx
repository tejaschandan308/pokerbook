"use client";

import { useEffect, useId, useRef } from "react";
import { actionButton, monoLabel } from "./styles";

/**
 * Shown when share and clipboard both fail: the text is pre-selected in a
 * read-only field so it can be copied by hand.
 */
export function CopyFallback({
  label,
  text,
  multiline = false,
  onDismiss,
}: {
  label: string;
  text: string;
  multiline?: boolean;
  onDismiss: () => void;
}) {
  const fieldRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const fieldId = useId();
  const hintId = useId();

  useEffect(() => {
    fieldRef.current?.focus();
    fieldRef.current?.select();
  }, []);

  const fieldStyle = {
    marginTop: 8,
    width: "100%",
    border: "1px solid var(--rule-strong)",
    background: "var(--bg-elev)",
    padding: "10px 12px",
    fontSize: 16,
    lineHeight: 1.5,
    color: "var(--ink)",
    outline: "none",
    resize: "none" as const,
  };

  return (
    <div
      role="alert"
      style={{ marginTop: 12, border: "1px solid var(--rule-strong)", background: "var(--bg-card)", padding: 14 }}
    >
      <label htmlFor={fieldId} style={{ ...monoLabel, color: "var(--terra)" }}>
        {label}
      </label>
      <p id={hintId} style={{ marginTop: 6, fontSize: 13, lineHeight: 1.5, color: "var(--ink-soft)" }}>
        Couldn&apos;t copy automatically. Select the text below and copy it.
      </p>
      {multiline ? (
        <textarea
          ref={fieldRef}
          id={fieldId}
          readOnly
          rows={Math.min(8, text.split("\n").length + 1)}
          value={text}
          aria-describedby={hintId}
          onFocus={(event) => event.currentTarget.select()}
          style={fieldStyle}
          className="focus:border-[var(--terra)]"
        />
      ) : (
        <input
          ref={fieldRef}
          id={fieldId}
          readOnly
          value={text}
          aria-describedby={hintId}
          onFocus={(event) => event.currentTarget.select()}
          style={{ ...fieldStyle, height: 44 }}
          className="focus:border-[var(--terra)]"
        />
      )}
      <button
        type="button"
        onClick={onDismiss}
        style={{ ...actionButton, marginTop: 10, border: "1px solid var(--rule)", color: "var(--ink-soft)" }}
        className="hover:border-[var(--ink)] hover:text-[var(--ink)]"
      >
        done.
      </button>
    </div>
  );
}
