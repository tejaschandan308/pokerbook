import Link from "next/link";
import type { ReactNode } from "react";

export function AppHeader({
  right,
  back,
  label = "Home",
}: {
  right?: ReactNode;
  back?: string;
  label?: string;
}) {
  return (
    <div className="gameTrail">
      <Link href={back ?? "/"}>← {label}</Link>
      {right && <div>{right}</div>}
    </div>
  );
}
