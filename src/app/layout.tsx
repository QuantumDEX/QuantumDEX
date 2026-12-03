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
  title: {
    default: "Quantum DEX — Post-Quantum WOTS+ RFQ DEX on Elysium",
    template: "%s | Quantum DEX",
  },
  description:
    "Open-source post-quantum RFQ DEX and Merkle custody vault on Elysium (99901). Zero ECDSA for custody or quotes — pure on-chain WOTS+ hash verification.",
  alternates: {
    canonical: "https://qntmdex.fun",
  },
  openGraph: {
    type: "website",
    url: "https://qntmdex.fun",
    siteName: "Quantum DEX",
    title: "Quantum DEX — Post-Quantum WOTS+ RFQ DEX on Elysium",
    description:
      "Open-source post-quantum RFQ DEX & Merkle custody vault on Elysium. Zero ECDSA — pure on-chain WOTS+ verification.",
    images: [
      {
        url: "https://qntmdex.fun/og-banner.png",
        width: 1200,
        height: 630,
        alt: "Quantum DEX — Post-Quantum WOTS+ RFQ DEX & Vault on Elysium",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    site: "@QntmDex",
    creator: "@QntmDex",
    title: "Quantum DEX — Post-Quantum WOTS+ RFQ DEX on Elysium",
    description:
      "Open-source post-quantum RFQ DEX & Merkle custody vault on Elysium. Zero ECDSA — pure on-chain WOTS+ verification.",
    images: ["https://qntmdex.fun/og-banner.png"],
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
