import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import StudioShell from "@/app/components/StudioShell";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// A fresh CSP nonce is generated for every rendered request.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: "Tonehouse Studio Ops",
  description: "Tonehouse Studio Ops",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full bg-zinc-950 text-zinc-100">
        <StudioShell>{children}</StudioShell>
      </body>
    </html>
  );
}
