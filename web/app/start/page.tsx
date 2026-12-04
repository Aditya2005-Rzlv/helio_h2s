import { redirect } from "next/navigation";

// The first landing page was replaced by the home page. This address is kept so old links still open.
export default function StartPage() {
  redirect("/");
}
