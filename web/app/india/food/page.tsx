import { redirect } from "next/navigation";

// Food is a layer of the India page. This address is kept so old links still open.
export default function FoodPage() {
  redirect("/india?layer=food");
}
