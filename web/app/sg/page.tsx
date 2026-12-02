import AreaWorkspace from "@/components/v2/AreaWorkspace";

// Opens on Jurong East, the area tuned and checked end to end for the proof of concept.
// /sg?island=1 shows the whole island as one living 3D world.
export default function SingaporePage({ searchParams }: { searchParams: { island?: string } }) {
  return <AreaWorkspace areaId={searchParams.island ? null : "jurong_east"} />;
}
