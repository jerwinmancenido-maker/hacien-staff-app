/**
 * Shell parity (Settings plan §8 PR 2; the parity rule + baseline duty).
 *
 * PR 2 replaces the settings page's hand-built frame — PageHeader,
 * section nav, section intro — with the settings.shell spec rendered
 * through the catalog. The golden fixture below was captured from the
 * pre-PR2 rendering at staging dc305f01 (the SECTIONS table in
 * page.tsx, which the page still owns; a drift guard at the bottom
 * pins the fixture to that source). For every one of the nine
 * sections, the spec-rendered frame must match the legacy frame
 * (replicated here from the pre-PR2 page.tsx markup) on:
 * - the visible text (harness extractText);
 * - the ordered anchor list (href, class, text) — nav links and the
 *   users section's Add user header action;
 * - the ordered class-attribute skeleton of the whole frame.
 * The section body is a marker element supplied as host content on
 * both sides, so the comparison covers the frame only.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams(""),
}));

import Link from "next/link";
import { PageHeader } from "@/components/ui";
import { PlusIcon } from "@/components/Icons";
import { SpecSurface } from "@/lib/settings/catalog/render";
import { SETTINGS_CATALOG } from "@/lib/settings/catalog/catalog";
import { validateSpec } from "@/lib/settings/catalog/validate";
import {
  settingsShellModel,
  settingsShellSpec,
} from "@/lib/settings/catalog/specs/shell";
import { extractText } from "./settings-parity-harness";

// ---------------------------------------------------------------- golden
// Captured from the pre-PR2 page.tsx SECTIONS table at dc305f01 (§8
// baseline duty: the fixture is the baseline, not the previous code).
const GOLDEN_SECTIONS = [
  { key: "company", label: "Company and letterhead", help: "Your company details and the letterhead on every print. Changes apply to new documents only." },
  { key: "documents", label: "Documents and numbering", help: "How document numbers run, and when business documents warn about expiry." },
  { key: "quote-terms", label: "Quote terms", help: "Approval limits, quote validity, and the payment terms offered on quotes." },
  { key: "tax", label: "Tax and BIR", help: "Tax year, BIR calendar, and withholding rates. Check with your accountant when unsure." },
  { key: "booklet", label: "Invoice booklet", help: "Booklet invoice numbers and how collections are recorded." },
  { key: "businesses", label: "Businesses", help: "Other businesses whose transactions you record in this app. Their orders stay out of this company's sales, Books and tax." },
  { key: "users", label: "Users and roles", help: "Who can sign in, and what each person may do." },
  { key: "api-keys", label: "API keys", help: "Keys for other software using /api/v1. Every key acts as the API / Bot user; the full key is shown once, at creation." },
  { key: "audit", label: "Audit log", help: "Every change, sign-in and settings save, plus past settings versions. Records are never deleted." },
] as const;

const VERSION_LINE =
  "Version 42 · in effect since 08 Dec 2026, 9:41 pm. Every save makes a new version; existing documents keep theirs.";

const BODY = createElement("p", { className: "body-marker" }, "Section body marker");

// ------------------------------------------------------------- legacy frame
// The pre-PR2 page.tsx frame, replicated verbatim (structure + classes).
// Written with createElement — the unit project globs *.test.ts only.
function LegacyShell({ section }: { section: string }) {
  const active = GOLDEN_SECTIONS.find((t) => t.key === section) ?? GOLDEN_SECTIONS[0];
  return createElement(
    "div",
    { className: "settings-shell" },
    createElement(PageHeader, {
      title: "Settings",
      subtitle: VERSION_LINE,
      actions:
        section === "users"
          ? createElement(
              Link,
              { className: "btn", href: "/settings/users/new" },
              createElement(PlusIcon),
              " Add user",
            )
          : undefined,
    }),
    createElement(
      "div",
      { className: "settings-layout" },
      createElement(
        "nav",
        { className: "settings-nav", "aria-label": "Settings sections" },
        GOLDEN_SECTIONS.map((t) =>
          createElement(
            Link,
            {
              key: t.key,
              className: `settings-nav-link${section === t.key ? " active" : ""}`,
              href: `/settings?tab=${t.key}`,
            },
            t.label,
          ),
        ),
      ),
      createElement(
        "div",
        { className: "settings-page" },
        createElement(
          "div",
          { className: "card settings-section-intro" },
          createElement("h2", { className: "settings-section-title" }, active.label),
          createElement("p", { className: "small muted" }, active.help),
        ),
        BODY,
      ),
    ),
  );
}

function SpecShell({ section }: { section: string }) {
  const active = GOLDEN_SECTIONS.find((t) => t.key === section) ?? GOLDEN_SECTIONS[0];
  return createElement(SpecSurface, {
    spec: settingsShellSpec(VERSION_LINE),
    model: settingsShellModel({
      navItems: GOLDEN_SECTIONS.map((t) => ({ key: t.key, label: t.label })),
      activeSection: section,
      introTitle: active.label,
      introHelp: active.help,
    }),
    hostContent: {
      shell: BODY,
      "shell:actions":
        section === "users"
          ? createElement(
              Link,
              { className: "btn", href: "/settings/users/new" },
              createElement(PlusIcon),
              " Add user",
            )
          : undefined,
    },
  });
}

// ------------------------------------------------------------- extraction
type Anchor = { href: string | undefined; cls: string | undefined; text: string };
function anchors(html: string): Anchor[] {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    href: /\bhref="([^"]*)"/.exec(m[1]!)?.[1],
    cls: /\bclass="([^"]*)"/.exec(m[1]!)?.[1],
    text: extractText(m[2]!),
  }));
}
function classSkeleton(html: string): string[] {
  return [...html.matchAll(/\bclass="([^"]*)"/g)].map((m) => m[1]!);
}

// ------------------------------------------------------------------ tests
describe("settings shell parity (PR 2)", () => {
  it("the shell spec validates against the catalog", () => {
    expect(validateSpec(settingsShellSpec(VERSION_LINE), SETTINGS_CATALOG)).toEqual([]);
  });

  for (const section of GOLDEN_SECTIONS) {
    it(`frame parity — ${section.key}`, () => {
      const legacy = renderToStaticMarkup(createElement(LegacyShell, { section: section.key }));
      const spec = renderToStaticMarkup(createElement(SpecShell, { section: section.key }));
      expect(extractText(spec)).toBe(extractText(legacy));
      expect(anchors(spec)).toEqual(anchors(legacy));
      expect(classSkeleton(spec)).toEqual(classSkeleton(legacy));
    });
  }

  it("the users header action rides the actions slot; other sections have none", () => {
    const users = renderToStaticMarkup(createElement(SpecShell, { section: "users" }));
    expect(users).toContain('href="/settings/users/new"');
    expect(users).toContain("Add user");
    const company = renderToStaticMarkup(createElement(SpecShell, { section: "company" }));
    expect(company).not.toContain("/settings/users/new");
  });

  it("the golden fixture still matches the page's SECTIONS source", () => {
    const page = readFileSync("src/app/(app)/settings/page.tsx", "utf8");
    for (const s of GOLDEN_SECTIONS) {
      expect(page).toContain(`key: "${s.key}", label: "${s.label}"`);
      expect(page).toContain(s.help);
    }
    // The version line's fixed wording is the page's own template.
    expect(page).toContain("· in effect since");
    expect(page).toContain("Every save makes a new version; existing documents keep theirs.");
  });
});
