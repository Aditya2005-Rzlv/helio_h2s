import type { Metadata } from "next";
import CountryWorld from "@/components/v2/CountryWorld";
import { travelOptions } from "@/lib/world/travelOptions";

export const metadata: Metadata = { title: "HELIOS Thailand" };

export default function Page({ searchParams }: { searchParams: { layer?: string } }) {
  return <CountryWorld country="thailand" initial={typeof searchParams.layer === "string" ? searchParams.layer : undefined} cities={travelOptions()} />;
}
