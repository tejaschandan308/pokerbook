import MemberInvite from "./member-invite";
import { Nav } from "@/components/desk";
import { notFound, redirect } from "next/navigation";
import { supabase } from "@/lib/supabase";

type ShortSessionPageProps = {
  params: Promise<{
    code: string;
  }>;
};

export default async function ShortSessionPage({
  params,
}: ShortSessionPageProps) {
  const { code } = await params;
  const shortCode = code.trim();

  if (!supabase || !/^[A-Za-z0-9]{8}$/.test(shortCode)) {
    notFound();
  }

  const { data: session, error } = await supabase
    .from("sessions")
    .select("id,status")
    .eq("short_code", shortCode)
    .maybeSingle();

  if (error) {
    return <main className="desk ledger ledgerSecondary"><Nav/>
      <div className="wrap pageBand">
        <div><small>Table invite</small><h1>Connection interrupted</h1>
          <p>We couldn’t reach the table. Check your connection and try again.</p></div>
        <a className="solid" href={`/s/${shortCode}`}>Retry →</a>
      </div>
    </main>;
  }
  if (!session) {
    return <MemberInvite code={shortCode}/>;
  }

  if (session.status === "ended") {
    redirect(`/session/${session.id}/summary`);
  }

  redirect(`/session/${session.id}`);
}
