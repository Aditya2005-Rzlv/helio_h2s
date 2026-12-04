// heliosfield://check/<id>, the same path as the site's /check/<id> link, opens the paid job.
import { Redirect, useLocalSearchParams } from "expo-router";

export default function CheckLink() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return <Redirect href={{ pathname: "/job", params: id ? { id } : {} }} />;
}
