import { requirePagePermission } from "@/lib/auth/current-user";
import { withConnectionRetry } from "@/lib/connection-retry";
import { loadSalesPerformance } from "@/lib/sales-performance/load";
import { SalesPerformanceView } from "@/components/sales-performance/SalesPerformanceView";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sales Performance",
};

type Search = { period?: string; category?: string; drill?: string };

export default async function SalesPerformancePage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePagePermission("manage_billing");
  const sp = await searchParams;
  const data = await withConnectionRetry(() =>
    loadSalesPerformance({
      user,
      period: sp.period,
      category: sp.category,
    }),
  );
  const drillKey = typeof sp.drill === "string" && sp.drill in data.model.drills ? sp.drill : undefined;
  return <SalesPerformanceView data={data} drillKey={drillKey} />;
}
