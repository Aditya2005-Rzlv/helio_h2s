import type { Metadata } from "next";
import FoodCheckOrder from "@/components/food/FoodCheckOrder";

export const metadata: Metadata = { title: "HELIOS Food — paid site checks", description: "Pay a local person to photograph that a ration shop is open and stocked, that grain was delivered, or that a kitchen is serving." };

export default function Page() {
  return <FoodCheckOrder />;
}
