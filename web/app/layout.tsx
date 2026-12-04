import type { Metadata } from "next";
import "./globals.css";
import "./access.css";
import CityTransitionProvider from "@/components/city/CityTransitionProvider";
import AccessPanel from "@/components/next/AccessPanel";
import WalkthroughBar from "@/components/next/WalkthroughBar";

export const metadata: Metadata = {
  title: "HELIOS — planning and early warning for cities and districts",
  description:
    "Test a plan before it is built, and see heat, flood and food risk before it arrives. City simulation in Singapore, district food forecasts and city warnings in India, flood cases in Thailand and India. Built from open data, with every number traced to its source.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="bg-bg">
        <CityTransitionProvider>
          {children}
          <WalkthroughBar />
        </CityTransitionProvider>
        <AccessPanel />
      </body>
    </html>
  );
}
