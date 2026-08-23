import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Gamefella",
  description: "A lightweight ABC 5 Dasar game room launcher.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
