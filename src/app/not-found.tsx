import Link from "next/link";
import { Nav } from "@/components/desk";

export default function NotFound() {
  return (
    <main className="desk ledger ledgerSecondary">
      <Nav />
      <div className="wrap">
        <section className="pageBand">
          <div>
            <h1>Page not found</h1>
            <p>Check the link, or head back to the game room.</p>
          </div>
          <Link href="/" className="solid">Game room →</Link>
        </section>
      </div>
    </main>
  );
}
