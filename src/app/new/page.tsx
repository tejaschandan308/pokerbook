import { Nav } from "@/components/desk";
import { NewSessionForm } from "./new-session-form";

export default function NewSessionPage() {
  return (
    <main className="desk">
      <Nav />
      <div className="wrap sessionSetup">
        <NewSessionForm />
      </div>
    </main>
  );
}
