"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FormState } from "@/lib/validation/forms";
import { changeLeadStatusAction } from "@/app/(app)/leads/actions";
import { signalSessionExpired } from "@/components/useFormAction";

/**
 * Lead status changer (leads inbox, PR 4): a status select + Set button on
 * the detail page. The action writes the status, its LeadStatusEvent and
 * the audit row in one transaction, so the customer's tracking read moves
 * in step.
 */
export function LeadStatusChanger({
  leadId,
  current,
  options,
}: {
  leadId: string;
  current: string;
  options: Array<{ value: string; label: string }>;
}) {
  const router = useRouter();
  const [status, setStatus] = useState(current);
  const [state, setState] = useState<FormState>({});
  const [pending, setPending] = useState(false);

  async function onClick() {
    setPending(true);
    const res = await changeLeadStatusAction(leadId, status);
    signalSessionExpired(res);
    setPending(false);
    if (res.ok) router.refresh();
    else setState(res);
  }

  return (
    <div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <label className="small" htmlFor="lead-status-select">
          Status
        </label>
        <select id="lead-status-select" value={status} onChange={(e) => setStatus(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button type="button" className="btn" onClick={onClick} disabled={pending || status === current}>
          {pending ? "Setting…" : "Set status"}
        </button>
      </div>
      {state.message && !state.ok && (
        <div className="alert error" role="alert">
          {state.message}
        </div>
      )}
    </div>
  );
}
