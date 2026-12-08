/**
 * Users list data model (Settings plan §6.1, PR 3).
 *
 * The pure row builder behind the spec-rendered Users list: the settings
 * page feeds the §6.1 spec's data model with these rows, and the parity
 * test (tests/settings-users-parity.test.ts) builds its new-path leg
 * from this same function, so the proof exercises the page's real
 * mapping, not a replica.
 *
 * Chip labels follow the catalog's single pair (§5 #29): "Can see
 * costs" / "Can't see costs" — the same words on the chip, the user
 * form's checkbox and the audit filter. (The list previously said
 * "Cost hidden" for the negative; that was the O7 inconsistency.)
 */
import type { User } from "@prisma/client";
import { roleLabel } from "@/lib/permissions";
import { API_BOT_EMAIL } from "@/lib/api/bot-user";

export type UserListRow = {
  id: string;
  name: string;
  email: string;
  inactive: boolean;
  chips: Array<{ label: string; tone: "green" | "amber" | "red" | "grey" | "dark" | "blue" }>;
  meta: Array<{ label: string; value: string }>;
  sortValues: { name: string; roles: string; costs: number; status: number };
};

export function userListRow(u: User): UserListRow {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    inactive: !u.active,
    chips: [
      { label: roleLabel(u), tone: "grey" },
      {
        label: u.canSeeCosts ? "Can see costs" : "Can't see costs",
        tone: u.canSeeCosts ? "blue" : "grey",
      },
      ...(u.email === API_BOT_EMAIL
        ? [{ label: "API bot – can't sign in", tone: "grey" as const }]
        : !u.active
          ? [{ label: "Turned off", tone: "red" as const }]
          : u.passwordHash
            ? [{ label: "Active", tone: "green" as const }]
            : [{ label: "Invited", tone: "blue" as const }]),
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
  };
}
