import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Gamefella",
  description: "Ruang permainan ABC 5 Dasar yang ringan dan mudah dimainkan.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
