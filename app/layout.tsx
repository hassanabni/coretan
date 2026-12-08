import type { Metadata, Viewport } from "next";
import { Geist, Shantell_Sans } from "next/font/google";
import "./globals.css";

const geist = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const hand = Shantell_Sans({ variable: "--font-hand", subsets: ["latin"], weight: ["400", "500"] }); // clear, upright handwriting: maths stays readable

export const metadata: Metadata = {
  title: "Coretan: AI maths tutor inside your notebook",
  description: "Write maths by hand. Coretan watches quietly, flags mistakes, gives hints, finishes calculations in handwriting and draws graphs.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 1, userScalable: false };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} ${hand.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
