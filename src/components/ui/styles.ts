import type { CSSProperties } from "react";

export const MONO = "var(--font-jetbrains-mono), ui-monospace, monospace";
export const SERIF = "var(--font-instrument-serif), serif";

/** Small uppercase tracked label (stat labels, field labels). */
export const monoLabel: CSSProperties = {
  fontFamily: MONO,
  fontSize: 10,
  fontWeight: 500,
  letterSpacing: "0.16em",
  textTransform: "uppercase",
  color: "var(--ink-mute)",
};

/** Base for mono uppercase buttons; callers add border/colour. */
export const monoButton: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  minHeight: 44,
  padding: "0 16px",
  background: "transparent",
  fontFamily: MONO,
  fontSize: 11,
  fontWeight: 500,
  letterSpacing: "0.12em",
  textTransform: "uppercase",
  cursor: "pointer",
  transition: "background 0.15s ease, color 0.15s ease, border-color 0.15s ease",
};

/** Bordered inline alert used for failures. */
export const alertBox: CSSProperties = {
  border: "1px solid var(--terra)",
  background: "var(--bg-card)",
  padding: "12px 14px",
  fontSize: 14,
  lineHeight: 1.5,
  color: "var(--terra)",
};
