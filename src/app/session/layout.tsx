import { Nav } from "@/components/desk";
import "./table.css";
import "./floor.css";

export default function SessionLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="desk game">
      <Nav />
      {children}
    </div>
  );
}
