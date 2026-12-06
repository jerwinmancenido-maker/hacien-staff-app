// Step 5 task 6.2 (findings 201 Major + 204): search affordances tell the
// truth. (201) Both global search surfaces render ONE shared placeholder
// constant that names the FINAL coverage of the search groups (after task
// 6.1 added collections + deliveries) — the old "Search quotes, SOs,
// customers…" text survives nowhere. (204) The four submit-on-Enter lists
// (Quotes, Sales orders, Purchase orders, Customers) carry the visible
// "Press Enter to search" hint beside their search form; the live-filter
// lists (Billings / Collections via BillingListFilters) carry NO hint —
// the hint is exactly the visible difference between the two behaviours.
//
// Fix round (cold review of PR #469, findings 1–4): the coverage pin is
// EXHAUSTIVE — every group title the search core builds is extracted from
// groups.ts and compared set-for-set with the expected coverage, so ADDING
// a group fails this file until the title→term mapping below and the
// placeholder constant are updated together (adding a group is exactly how
// finding 201 happened). All source pins run on comment-stripped source, so
// a commented-out hint, group title or placeholder usage cannot pass. The
// hint component's own render is pinned too.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GLOBAL_SEARCH_PLACEHOLDER } from "@/lib/search/top-search";
import { SEARCH_SUBMIT_HINT_TEXT } from "@/components/SearchSubmitHint";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

/**
 * Strip // line comments, /* *\/ block comments and JSX {/* *\/} comments
 * (the block form, braces remain) while leaving string and template
 * literals intact, so source pins cannot be satisfied by dead text.
 */
const stripComments = (src: string): string => {
  let out = "";
  type Frame = { kind: "code"; braces: number } | { kind: "template" };
  const stack: Frame[] = [{ kind: "code", braces: 0 }];
  let mode: "code" | "single" | "double" | "line" | "block" = "code";
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    const next = src[i + 1];
    const top = stack[stack.length - 1]!;
    if (mode === "line") {
      if (ch === "\n") {
        mode = "code";
        out += ch;
      }
      continue;
    }
    if (mode === "block") {
      if (ch === "*" && next === "/") {
        mode = "code";
        i++;
      } else if (ch === "\n") {
        out += ch;
      }
      continue;
    }
    if (mode === "single" || mode === "double") {
      out += ch;
      if (ch === "\\") {
        if (next !== undefined) {
          out += next;
          i++;
        }
      } else if ((mode === "single" && ch === "'") || (mode === "double" && ch === '"')) {
        mode = "code";
      }
      continue;
    }
    if (top.kind === "template") {
      out += ch;
      if (ch === "\\") {
        if (next !== undefined) {
          out += next;
          i++;
        }
      } else if (ch === "`") {
        stack.pop();
      } else if (ch === "$" && next === "{") {
        out += next;
        i++;
        stack.push({ kind: "code", braces: 0 });
      }
      continue;
    }
    // Code frame.
    if (ch === "/" && next === "/") {
      mode = "line";
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      mode = "block";
      i++;
      continue;
    }
    if (ch === "'") {
      mode = "single";
      out += ch;
      continue;
    }
    if (ch === '"') {
      mode = "double";
      out += ch;
      continue;
    }
    if (ch === "`") {
      stack.push({ kind: "template" });
      out += ch;
      continue;
    }
    if (ch === "{") {
      top.braces++;
      out += ch;
      continue;
    }
    if (ch === "}") {
      if (top.braces === 0 && stack.length > 1) {
        stack.pop();
      } else {
        top.braces--;
      }
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
};

const readLive = (rel: string) => stripComments(read(rel));

/**
 * The title→placeholder-term mapping is explicit on purpose: a group title
 * with no entry here fails the exhaustive pin loudly, forcing the mapping
 * and the coverage roster it stands for to be updated together with any
 * new group. (The placeholder itself is now the summary form and no
 * longer enumerates the groups, so it does not change with the roster.)
 */
const GROUP_TITLE_TO_PLACEHOLDER_TERM: Record<string, string> = {
  Quotes: "quotes",
  "Sales orders": "SOs",
  Billings: "billings",
  Collections: "collections",
  Deliveries: "deliveries",
  "Purchase Orders": "POs",
  Items: "items",
  Suppliers: "suppliers",
  Receiving: "receiving",
  Customers: "customers",
};

const COVERAGE_TERMS = Object.values(GROUP_TITLE_TO_PLACEHOLDER_TERM);

/** Every `title: "…"` entry the search core builds, from live source. */
const extractGroupTitles = (groupsSource: string): string[] => {
  const titles: string[] = [];
  for (const match of groupsSource.matchAll(/title:\s*"([^"]+)"/g)) {
    titles.push(match[1]!);
  }
  return titles;
};

describe("201: the global search placeholder summarises the final coverage, written once", () => {
  // B6 (finding 763, N-21 leg) supersedes the enumeration form of this pin:
  // the 6.2 enumeration measured 573px of text against a 198px topbar input
  // at 1280 and 733px against 312px in the Finder at 390 — cut off mid-word
  // on every global surface at both widths, with no room to grow either
  // input at 390. The placeholder is now the summary "Search everything…",
  // whose coverage claim is exactly the roster below: every group in
  // GROUP_TITLE_TO_PLACEHOLDER_TERM is what "everything" covers, and the
  // exhaustive group-set pin in the next test keeps that roster honest.
  it("the shared constant is the B6 summary of the coverage roster", () => {
    expect(GLOBAL_SEARCH_PLACEHOLDER).toBe("Search everything\u2026");
    expect(GLOBAL_SEARCH_PLACEHOLDER.startsWith("Search ")).toBe(true);
    // The roster the summary stands for still names every covered group.
    expect(COVERAGE_TERMS.length).toBe(10);
  });

  it("the constant's coverage matches the groups the search core builds — exhaustively, both directions", () => {
    const extracted = extractGroupTitles(readLive("src/app/(app)/search/groups.ts"));
    const expectedTitles = Object.keys(GROUP_TITLE_TO_PLACEHOLDER_TERM);
    // Exact set equality: same count, same members, no duplicates. An
    // ADDED group (the drift that caused 201) makes extracted longer; a
    // removed or renamed group breaks membership the other way.
    expect(extracted.length).toBe(expectedTitles.length);
    expect(new Set(extracted).size).toBe(extracted.length);
    expect([...extracted].sort()).toEqual([...expectedTitles].sort());
    // And every extracted group has a roster entry — the roster is what
    // the B6 summary placeholder "Search everything…" stands for (the
    // enumeration itself no longer fits any global input; see above).
    for (const title of extracted) {
      const term = GROUP_TITLE_TO_PLACEHOLDER_TERM[title];
      expect(term, `no placeholder term mapped for group title "${title}"`).toBeDefined();
    }
  });

  it("both global surfaces render the shared constant, not a literal", () => {
    for (const rel of ["src/components/TopbarSearch.tsx", "src/components/FinderPalette.tsx"]) {
      const src = readLive(rel);
      expect(src).toContain("placeholder={GLOBAL_SEARCH_PLACEHOLDER}");
      expect(src).toContain("GLOBAL_SEARCH_PLACEHOLDER");
    }
  });

  it("the old short placeholder text survives nowhere in src", () => {
    const surfaces = [
      "src/components/TopbarSearch.tsx",
      "src/components/FinderPalette.tsx",
      "src/lib/search/top-search.ts",
    ];
    for (const rel of surfaces) {
      expect(readLive(rel)).not.toContain('placeholder="Search quotes, SOs, customers');
    }
  });
});

const SUBMIT_LISTS: Record<string, string> = {
  quotes: "src/app/(app)/quotes/page.tsx",
  "sales-orders": "src/app/(app)/sales-orders/page.tsx",
  "purchase-orders": "src/app/(app)/purchase-orders/page.tsx",
  customers: "src/app/(app)/customers/page.tsx",
};

describe("204: submit-on-Enter lists carry the hint; live-filter lists do not", () => {
  it("the hint text is the plain instruction", () => {
    expect(SEARCH_SUBMIT_HINT_TEXT).toBe("Press Enter to search");
  });

  it("SearchSubmitHint renders the hint text inside the search-submit-hint element", () => {
    const src = readLive("src/components/SearchSubmitHint.tsx");
    expect(src).toContain('className="search-submit-hint"');
    expect(src).toMatch(/<span className="search-submit-hint">\{SEARCH_SUBMIT_HINT_TEXT\}<\/span>/);
  });

  for (const [name, rel] of Object.entries(SUBMIT_LISTS)) {
    it(`${name}: the hint sits in the toolbar right after the search form — never inside the pill`, () => {
      const src = readLive(rel);
      const formStart = src.indexOf('<form className="search-pill"');
      const formEnd = src.indexOf("</form>", formStart);
      const hintAt = src.indexOf("<SearchSubmitHint />", formStart);
      const inputAt = src.indexOf('name="q"', formStart);
      expect(formStart).toBeGreaterThan(-1);
      expect(inputAt).toBeGreaterThan(formStart);
      expect(inputAt).toBeLessThan(formEnd);
      // Beside the pill, not inside it: inside, the hint steals input width
      // and clips the placeholder mid-word (D30 family, seen in captures).
      expect(hintAt).toBeGreaterThan(formEnd);
      expect(src.slice(formEnd, hintAt)).not.toContain("<Link");
      expect(src).toContain('import { SearchSubmitHint } from "@/components/SearchSubmitHint";');
    });
  }

  it("the four lists still submit (server form, no live onChange filter on the search input)", () => {
    for (const rel of Object.values(SUBMIT_LISTS)) {
      const src = readLive(rel);
      const formStart = src.indexOf('<form className="search-pill"');
      const formEnd = src.indexOf("</form>", formStart);
      const form = src.slice(formStart, formEnd);
      expect(form).toContain('role="search"');
      expect(form).not.toContain("onChange");
    }
  });

  it("Billings / Collections stay live-filtered and carry no hint", () => {
    const filters = readLive("src/components/billing/BillingListFilters.tsx");
    expect(filters).toContain("onChange");
    expect(filters).toContain("onSearchChange");
    expect(filters).not.toContain("SearchSubmitHint");
    for (const rel of ["src/app/(app)/billing/billings/page.tsx", "src/app/(app)/billing/collections/page.tsx"]) {
      expect(readLive(rel)).not.toContain("SearchSubmitHint");
    }
  });
});
