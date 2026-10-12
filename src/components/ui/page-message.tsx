import type { ReactNode } from "react";
import { MONO, SERIF } from "./styles";

/** Full-page loading / not-found / error state shared by the session screens. */
export function PageMessage({
  eyebrow,
  headline,
  body,
  action,
  busy = false,
}: {
  eyebrow: string;
  headline: string;
  body?: ReactNode;
  action?: ReactNode;
  busy?: boolean;
}) {
  return (
    <div
      role={busy ? "status" : undefined}
      aria-live={busy ? "polite" : undefined}
      style={{ paddingTop: "clamp(40px, 10vh, 80px)", paddingBottom: 80 }}
    >
      <p
        style={{
          fontFamily: MONO,
          fontSize: 11,
          fontWeight: 500,
          letterSpacing: "0.16em",
          textTransform: "uppercase",
          color: "var(--terra)",
        }}
      >
        {eyebrow}
      </p>
      <h1
        style={{
          fontFamily: SERIF,
          fontSize: "clamp(40px, 10vw, 88px)",
          fontWeight: 400,
          lineHeight: 0.98,
          letterSpacing: "-0.02em",
          color: "var(--ink)",
          marginTop: 18,
          overflowWrap: "anywhere",
        }}
      >
        {headline}
      </h1>
      {body ? (
        <div style={{ fontSize: 15, lineHeight: 1.6, color: "var(--ink-soft)", marginTop: 18, maxWidth: 480 }}>
          {body}
        </div>
      ) : null}
      {action ? <div style={{ marginTop: 24, display: "flex", flexWrap: "wrap", gap: 12 }}>{action}</div> : null}
    </div>
  );
}
