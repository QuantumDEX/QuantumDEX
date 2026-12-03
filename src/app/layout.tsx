import type { Metadata } from "next";
import type { ReactNode } from "react";
import { DM_Mono, Instrument_Sans, Tiny5 } from "next/font/google";
import "./globals.css";
import { Providers } from "@/components/Providers";
import { DeskShell } from "@/components/DeskShell";

const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-sans",
  display: "swap",
});

const dmMono = DM_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
});

const tiny5 = Tiny5({
  subsets: ["latin"],
  weight: ["400"],
  variable: "--font-pixel",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://qntmdex.fun"),
  title: "Quantum DEX (QNTM) — Post-Quantum RFQ DEX on Elysium",
  description:
    "Hash-based WOTS+ post-quantum quote pairs, Merkle custody vaults, and atomic RFQ settlement on Elysium (Chain ID 99901).",
  alternates: {
    canonical: "https://qntmdex.fun",
  },
  openGraph: {
    type: "website",
    url: "https://qntmdex.fun",
    siteName: "Quantum DEX",
    title: "Quantum DEX (QNTM) — Post-Quantum RFQ DEX on Elysium",
    description:
      "Hash-based WOTS+ post-quantum quote pairs, Merkle custody vaults, and atomic RFQ settlement on Elysium (Chain ID 99901).",
  },
  twitter: {
    card: "summary_large_image",
    site: "@QntmDex",
    creator: "@QntmDex",
    title: "Quantum DEX (QNTM) — Post-Quantum RFQ DEX on Elysium",
    description:
      "Hash-based WOTS+ post-quantum quote pairs, Merkle custody vaults, and atomic RFQ settlement on Elysium (Chain ID 99901).",
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${instrumentSans.variable} ${dmMono.variable} ${tiny5.variable}`}
    >
      <body>
        <Providers>
          <DeskShell>{children}</DeskShell>
        </Providers>
      </body>
    </html>
  );
}
