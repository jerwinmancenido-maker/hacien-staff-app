import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can, canSeeTin } from "@/lib/permissions";
import { getBillingPrintModel } from "@/lib/print/views";
import { PrintShell } from "@/components/docs/PrintShell";
import { currentTaxCategoryWarning } from "@/lib/print/tax-category";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const result = await getBillingPrintModel(id);
  return { title: result ? result.doc.number : "Print billing" };
}

export default async function PrintBillingPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePagePermission("view");
  const { id } = await params;
  const result = await getBillingPrintModel(id);
  if (!result) notFound();
  return (
    <PrintShell
      backHref={`/billing/billings/${id}`}
      doc={result.doc}
      missing={result.missing}
      canManageSettings={can(user, "manage_settings")}
      hideCounterpartyTin={!canSeeTin(user)}
      taxCategoryWarning={await currentTaxCategoryWarning()}
    />
  );
}
