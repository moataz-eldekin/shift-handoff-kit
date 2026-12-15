import type { Metadata } from "next";
import { Inter, Source_Serif_4 } from "next/font/google";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"], weight: ["400", "500", "600"] });
const serif = Source_Serif_4({ variable: "--font-source-serif", subsets: ["latin"], weight: ["400", "500"] });

export const metadata: Metadata = {
  title: "Shift handoff",
  description: "An open-source app built on Sully Text to JSON and Sully M1 that writes the I-PASS shift handoff from the day's chart: plain code keeps what is still true and scores how sick each patient is, M1 writes the handoff, plain code checks that no open item is missing and no number, medicine or plan is made up, one clinician signs and the next one reads it back.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} h-full`}>
      <body className="flex min-h-full flex-col bg-paper text-ink">{children}</body>
    </html>
  );
}
