/**
 * PR 0 SPIKE — the §6.1 Users surface rendered from its spec through
 * the settings catalog registry (plan §3). This page exists to prove
 * the renderer against the spike's four pass criteria beside the real
 * card at /settings?tab=users; it is not a replacement for it. PR 1
 * builds the catalog foundation properly and PR 3 migrates the real
 * Users tab. The data model below is built from the same query and the
 * same row mapping as the settings page's UsersTab, so the two cards
 * render the same users.
 */

import { requirePagePermission } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { roleLabel } from "@/lib/permissions";
import { API_BOT_EMAIL } from "@/lib/api/bot-user";
import { EmptyState, PageHeader } from "@/components/ui";
import { AccessReviewCard } from "../AccessReviewCard";
import { SpecSurface } from "@/lib/settings/catalog/render";
import { USERS_SPEC } from "@/lib/settings/catalog/specs/users";

export default async function SettingsSpikeUsersPage() {
  await requirePagePermission("manage_settings");
  const users = await db.user.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] });
  const lastReview = await db.accessReview.findFirst({ orderBy: { reviewedAt: "desc" } });

  const items = users.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    inactive: !u.active,
    chips: [
      { label: roleLabel(u), tone: "grey" },
      { label: u.canSeeCosts ? "Can see costs" : "Cost hidden", tone: u.canSeeCosts ? "blue" : "grey" },
      ...(u.email === API_BOT_EMAIL
        ? [{ label: "API bot – can't sign in", tone: "grey" }]
        : !u.active
          ? [{ label: "Turned off", tone: "red" }]
          : u.passwordHash
            ? [{ label: "Active", tone: "green" }]
            : [{ label: "Invited", tone: "blue" }]),
    ],
    meta: [
      { label: "Role", value: roleLabel(u) },
      { label: "Email", value: u.email },
      { label: "Costs", value: u.canSeeCosts ? "Yes" : "No" },
    ],
    sortValues: {
      name: u.name,
      roles: roleLabel(u),
      costs: u.canSeeCosts ? 0 : 1,
      status: u.active ? 0 : 1,
    },
  }));

  const model = { users: { view: "a", items } };

  return (
    <div className="settings-shell">
      <PageHeader
        title="Settings"
        subtitle="PR 0 spike — the Users list below is rendered from its A2UI spec (plan §6.1) through the settings catalog registry, beside the real card at Settings → Users and roles."
      />
      <div className="settings-page">
        {users.length === 0 ? (
          <div className="card settings-section">
            <EmptyState line="No users yet." />
          </div>
        ) : (
          <SpecSurface
            spec={USERS_SPEC}
            model={model}
            hostContent={{
              accessReview: <AccessReviewCard lastReviewedAt={lastReview?.reviewedAt ?? null} />,
            }}
            actionHrefs={{ "users.edit": "/settings/users/{id}" }}
          />
        )}
      </div>
    </div>
  );
}
