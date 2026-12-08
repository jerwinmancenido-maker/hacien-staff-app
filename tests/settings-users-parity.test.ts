/**
 * Settings PR 3 (Users) — parity + defect pins (plan §8 parity rule).
 *
 * 1. PARITY: the Users list rendered the conventional way (RecordList
 *    fed by the pre-PR 3 page mapping, replicated verbatim below as the
 *    golden baseline) vs the spec-rendered list (SpecSurface + the
 *    §6.1 tab spec + userListRow — the page's real new mapping) must
 *    read identically and link identically, in Card rows and Tile grid
 *    views, EXCEPT the two named O7 deltas this PR exists to make:
 *      - the costs chip reads "Can't see costs" (was "Cost hidden") —
 *        the §5 #29 single label pair;
 *      - the API bot row gains its Edit user menu (§5 #27: every row
 *        gets a menu). Its row link already landed on the same [id]
 *        page, so the anchor sets are unchanged.
 * 2. D3: the breadcrumb Users crumb resolves to the real route.
 * 3. D2: the tile-grid CSS carries the containment rules.
 * 4. Add/Edit user: FormActions at the bottom, Cancel to the real
 *    list route, and the posted field set unchanged.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ params: new URLSearchParams("view=a") }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => nav.params,
}));

import type { User } from "@prisma/client";
import { RecordList, type RecordItem } from "@/components/RecordList";
import { SpecSurface } from "@/lib/settings/catalog/render";
import { USERS_TAB_SPEC } from "@/lib/settings/catalog/specs/users";
import { userListRow } from "@/app/(app)/settings/users-model";
import { UserForm } from "@/app/(app)/settings/UserForm";
import { roleLabel } from "@/lib/permissions";
import { API_BOT_EMAIL } from "@/lib/api/bot-user";
import { breadcrumbTrailForPath } from "@/components/Sidebar";
import { extractFormFields, extractText } from "./settings-parity-harness";
import type { FormState } from "@/lib/validation/forms";

const noopAction = async (): Promise<FormState> => ({ ok: true });

function mkUser(partial: Partial<User>): User {
  return {
    id: "u0",
    name: "User",
    email: "user@example.com",
    position: null,
    signatureStorageKey: null,
    signatureMimeType: null,
    signatureFileName: null,
    passwordHash: "hash",
    totpSecret: null,
    isAdmin: false,
    isApprover: false,
    isStaff: true,
    isViewer: false,
    canSeeCosts: false,
    active: true,
    archivedAt: null,
    ...partial,
  } as User;
}

const USERS: User[] = [
  mkUser({ id: "u1", name: "Jerwin", email: "jerwin@example.com", isAdmin: true, isStaff: false, canSeeCosts: true }),
  mkUser({ id: "u2", name: "Jerwin", email: "jerwin.personal@example.com", isApprover: true, isStaff: false }),
  mkUser({ id: "u3", name: "Ana", email: "ana@example.com", passwordHash: null }),
  mkUser({ id: "u4", name: "Ben", email: "ben@example.com", active: false }),
  mkUser({ id: "u5", name: "API Bot", email: API_BOT_EMAIL, passwordHash: null }),
];

/** The pre-PR 3 page mapping, verbatim (the golden baseline). */
function legacyItems(users: User[]): RecordItem[] {
  return users.map((u) => ({
    id: u.id,
    href: `/settings/users/${u.id}`,
    inactive: !u.active,
    avatarName: u.name,
    title: u.name,
    subtitle: u.email,
    chips: [
      { label: roleLabel(u), tone: "grey" },
      {
        label: u.canSeeCosts ? "Can see costs" : "Cost hidden",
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
    menuItems: u.email === API_BOT_EMAIL ? [] : [{ label: "Edit user", href: `/settings/users/${u.id}` }],
    sortValues: {
      name: u.name,
      roles: roleLabel(u),
      costs: u.canSeeCosts ? 0 : 1,
      status: u.active ? 0 : 1,
    },
  }));
}

function anchors(html: string): string[] {
  return [...html.matchAll(/<a[^>]+href="([^"]+)"/g)].map((m) => m[1]!).sort();
}
function menuButtons(html: string): number {
  return (html.match(/row-menu-btn/g) ?? []).length;
}

describe("Users list parity (conventional vs §6.1 spec)", () => {
  for (const view of ["a", "c"]) {
    it(`reads and links identically in view=${view}, apart from the two named O7 deltas`, () => {
      nav.params = new URLSearchParams(`view=${view}`);
      const legacy = renderToStaticMarkup(
        createElement(RecordList, {
          listKey: "users",
          label: "Users",
          items: legacyItems(USERS),
          sortColumns: [
            { key: "name", label: "Name" },
            { key: "roles", label: "Role" },
            { key: "costs", label: "Costs" },
            { key: "status", label: "Status" },
          ],
          defaultSortKey: "name",
        }),
      );
      const spec = renderToStaticMarkup(
        createElement(SpecSurface, {
          spec: USERS_TAB_SPEC,
          model: { users: { items: USERS.map(userListRow) } },
          hostContent: { accessReview: createElement("div", null, "ACCESSREVIEWHOST") },
          actionHrefs: { "users.edit": "/settings/users/{id}" },
        }),
      );

      const legacyText = extractText(legacy);
      const specText = extractText(spec).replace("ACCESSREVIEWHOST", "").replace(/\s+/g, " ").trim();
      // Named delta 1: the chip pair. Both sides carry it the same
      // number of times once the legacy wording is renamed.
      expect(specText).toBe(legacyText.replaceAll("Cost hidden", "Can't see costs"));
      // Anchors identical (the bot row's stretched link already landed
      // on its [id] page; the menu joins it, it does not move it).
      expect(anchors(spec)).toEqual(anchors(legacy));
      // Named delta 2: one menu button per row on the spec side; the
      // legacy side is missing exactly the bot's.
      expect(menuButtons(spec)).toBe(USERS.length);
      expect(menuButtons(legacy)).toBe(USERS.length - 1);
    });
  }

  it("tells the two same-name accounts apart by email (O7)", () => {
    const text = extractText(
      renderToStaticMarkup(
        createElement(SpecSurface, {
          spec: USERS_TAB_SPEC,
          model: { users: { items: USERS.map(userListRow) } },
          hostContent: { accessReview: createElement("div", null, "") },
          actionHrefs: { "users.edit": "/settings/users/{id}" },
        }),
      ),
    );
    expect(text).toContain("jerwin@example.com");
    expect(text).toContain("jerwin.personal@example.com");
    expect(text).toContain("Can't see costs");
    expect(text).not.toContain("Cost hidden");
  });
});

describe("D3 — the breadcrumb Users crumb resolves to a real route", () => {
  it("Add user: Users links to /settings?tab=users, never the 404 index", () => {
    expect(breadcrumbTrailForPath("/settings/users/new")).toEqual([
      { label: "Settings", href: "/settings" },
      { label: "Users", href: "/settings?tab=users" },
      { label: "New", href: "/settings/users/new" },
    ]);
  });

  it("Edit user: the Users crumb is the real route; the record crumb keeps its own href", () => {
    const id = "cmvuh5exf000k3yhw1v604o62";
    expect(breadcrumbTrailForPath(`/settings/users/${id}`, "Ana")).toEqual([
      { label: "Settings", href: "/settings" },
      { label: "Users", href: "/settings?tab=users" },
      { label: "Ana", href: `/settings/users/${id}` },
    ]);
  });

  it("other trails are unchanged", () => {
    expect(breadcrumbTrailForPath("/books/tax/calendar")).toEqual([
      { label: "Books", href: "/books" },
      { label: "Tax calendar", href: "/books/tax/calendar" },
    ]);
    expect(breadcrumbTrailForPath("/settings/audit")).toEqual([
      { label: "Settings", href: "/settings" },
      { label: "Audit log", href: "/settings/audit" },
    ]);
  });
});

describe("D2 — tile grid containment rules are in the CSS", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  it("the grid track is capped at the grid's own width", () => {
    const block = /\.record-tile-grid\s*\{([^}]+)\}/.exec(css)?.[1] ?? "";
    expect(block).toContain("minmax(min(calc(280px");
    expect(block).toContain("100%");
  });
  it("tiles and tile content may shrink and wrap instead of overflowing", () => {
    expect(/\.record-tile-card\s*\{[^}]*min-width:\s*0/.test(css)).toBe(true);
    expect(/\.tile-sub\s*\{[^}]*overflow-wrap:\s*anywhere/.test(css)).toBe(true);
    expect(/\.tile-meta-val\s*\{[^}]*overflow-wrap:\s*anywhere/.test(css)).toBe(true);
    expect(/\.tile-head > \[data-no-row-click\]\s*\{\s*flex-shrink:\s*0/.test(css)).toBe(true);
  });
});

describe("Add/Edit user — FormActions (O10) and the unchanged payload", () => {
  it("renders the submit at the bottom with a Cancel link to the real list route", () => {
    const html = renderToStaticMarkup(createElement(UserForm, { user: null, action: noopAction }));
    expect(html).toContain("Add user and send invite");
    expect(html).toContain('href="/settings?tab=users"');
    expect(html).toContain("Cancel");
    expect(html).not.toContain("edit-topbar");
    // The actions row comes after the last field (Roles / costs).
    expect(html.indexOf("Cancel")).toBeGreaterThan(html.indexOf("Can see costs"));
  });

  it("posts exactly the field set the conventional form posted", () => {
    const html = renderToStaticMarkup(
      createElement(UserForm, { user: USERS[0]!, action: noopAction }),
    );
    const fields = extractFormFields(html);
    // The harness skips file inputs by design (its named blind spot),
    // so the signature input is asserted in the markup directly below;
    // every other named control must match the conventional field set.
    expect(html).toContain('name="signature"');
    expect([...fields.keys()].sort()).toEqual(
      ["canSeeCosts", "email", "name", "position", "roles"].sort(),
    );
    expect(fields.get("name")).toEqual(["Jerwin"]);
    expect(fields.get("email")).toEqual(["jerwin@example.com"]);
    expect(fields.get("roles")).toEqual(["ADMIN"]);
    expect(fields.get("canSeeCosts")).toEqual(["on"]);
  });
});
