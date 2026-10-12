import type { ReactNode } from "react";
import Link from "next/link";
import { SuitRow } from "./suit-row";

interface AppHeaderProps {
  right?: ReactNode;
}

export function AppHeader({ right }: AppHeaderProps) {
  return (
    <div style={{ paddingTop: 14, paddingBottom: 16 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Link
          href="/"
          className="wordmark-link"
          style={{
            display: "inline-flex",
            alignItems: "center",
            minHeight: 32,
            fontFamily:
              "var(--font-jetbrains-mono), ui-monospace, monospace",
            fontSize: 12,
            fontWeight: 500,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
          }}
        >
          pokerbook
        </Link>
        <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
          {right}
          <span aria-hidden="true" style={{ display: "inline-flex" }}>
            <SuitRow size={11} />
          </span>
        </div>
      </div>
      <div
        style={{ borderTop: "1px solid var(--rule)", marginTop: 12 }}
      />
    </div>
  );
}
