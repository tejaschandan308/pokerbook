import Link from "next/link";
import { NewSessionForm } from "./new-session-form";

export default function NewSessionPage() {
  return (
    <main className="desk ledger ledgerSetup">
      <nav className="ledgerSetupNav" aria-label="Game setup">
        <Link href="/"><span aria-hidden="true">‹</span> Game room</Link>
        <span>Pokerbook</span>
      </nav>
      <div className="wrap sessionSetup">
        <NewSessionForm />
      </div>
    </main>
  );
}
