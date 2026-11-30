import { ListSkeleton } from "@/components/ListSkeleton";

export default function Loading() {
  return <ListSkeleton label="Customers" page="customers" variant="cards" />;
}
