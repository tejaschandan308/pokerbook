import type { CSSProperties } from "react";

export const MONO = "var(--font-jetbrains-mono), ui-monospace, monospace";
export const SANS = "var(--font-geist-sans), system-ui, sans-serif";

/** Compact label (stat labels, field labels). */
export const monoLabel: CSSProperties = {
  fontFamily: MONO,
  fontSize: 12,
  fontWeight: 500,
  letterSpacing: "0.02em",
  textTransform: "none",
  color: "var(--ink-mute)",
};

/** Base for action buttons; callers add border/colour. */
export const actionButton: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  minHeight: 44,
  padding: "0 16px",
  background: "transparent",
  fontFamily: SANS,
  fontSize: 14,
  fontWeight: 600,
  letterSpacing: "0",
  textTransform: "none",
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
