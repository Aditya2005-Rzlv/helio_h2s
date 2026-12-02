import type { Metadata } from "next";
import FoodExplorer from "@/components/food/FoodExplorer";

export const metadata: Metadata = {
  title: "HELIOS Food — test food decisions for every district in India",
  description: "Season-ahead harvest ranges for 689 districts, a household response model, and a tester for ration, cash, kitchen and seed decisions. Every figure is labelled measured, modelled or assumed.",
};

export default function FoodPage() {
  return <FoodExplorer />;
}
