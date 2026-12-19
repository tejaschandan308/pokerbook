import type { Metadata } from "next";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource/jetbrains-mono/latin-500.css";
import { Providers } from "@/components/providers";
import "./globals.css";
import "./account/club.css";
import "./desk.css";
import "./inner.css";
import "./felt.css";
import "./ledger.css";
import "./ledger-secondary.css";
import "./lounge.css";

export const metadata: Metadata = {
  title: "Pokerbook",
  description: "buy-ins, cash-outs, and clean settlements for home poker nights.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
