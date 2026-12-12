import { requireUser } from "@/lib/auth/current-user";
import { EmptyState, PageHeader } from "@/components/ui";
import { ClockIcon } from "@/components/Icons";

export async function ComingSoon({ title, line }: { title: string; line: string }) {
  await requireUser();
  return (
    <>
      <PageHeader title={title} subtitle="Coming soon" />
      <div className="card">
        <EmptyState icon={<ClockIcon size={20} />} title="Coming soon" line={line} />
      </div>
    </>
  );
}
