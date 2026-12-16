import Link from "next/link";
import { Nav } from "@/components/desk";

export default function MissingTable() {
  return <main className="desk"><Nav/>
    <div className="wrap pageBand">
      <div><small>Table invite</small><h1>Table not found</h1>
        <p>Check the code with your host. Uppercase and lowercase letters matter.</p>
      </div>
      <Link className="solid" href="/#code">Try another code →</Link>
    </div>
  </main>;
}
