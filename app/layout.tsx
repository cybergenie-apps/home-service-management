import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/manrope";
import type { CSSProperties } from "react";
import { definition } from "@/lib/definition";
import "./globals.css";

export const dynamic="force-dynamic";

export const metadata:Metadata = {
  title:definition.title + " | Cyber Genie",
  description:definition.summary,
  icons:{icon:"/cyber-genie.png"},
  robots:{index:false,follow:false},
};

export default function RootLayout({children}:Readonly<{children:React.ReactNode}>) {
  return <html lang="en"><body style={{"--accent":definition.accent} as CSSProperties}>{children}</body></html>;
}
