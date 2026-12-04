import { redirect } from "next/navigation";

// Floods are looked at inside the country they happened in. This address is kept so old links
// still open: Kerala's flood under India, everything else under Thailand.
export default function FloodPage({ searchParams }: { searchParams: { case?: string } }) {
  redirect(searchParams.case === "periyar_2018" ? "/india?layer=flood" : "/bangkok?layer=flood");
}
