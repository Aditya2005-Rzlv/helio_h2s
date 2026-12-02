import FloodExplorer from "@/components/flood/FloodExplorer";

export const metadata = {
  title: "Flood simulation · HELIOS",
  description: "Two past floods re-run on a grid: water depth through time, what-if interventions, and how the result compares with satellite maps and river gauges. Planning model output, not a warning service.",
};

export default function FloodPage() {
  return <FloodExplorer />;
}
