/**
 * PR-E — empty-state icon census pins.
 *
 * The shared EmptyState used to render the same inbox-tray glyph on
 * every surface. PR-E censused every `<EmptyState` use in src (51
 * files) and gave each a fitting glyph from the app's own icon set,
 * via a new optional `icon` prop (default: the tray, unchanged).
 * RecordList forwards an `emptyIcon` prop for its callers.
 *
 * These pins keep the census complete: any NEW `<EmptyState` added
 * without an `icon` fails the scan, a `<RecordList` caller that omits
 * `emptyIcon` fails it too (that door silently fell back to the tray
 * and the first version of this scan could not see it), and the
 * plan-named surfaces (reminders bell, transfers swap arrows, store
 * orders cart, registers book) are pinned by name. The full census
 * table lives in the PR-E body.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyState } from "@/components/ui";
import { BellIcon, InboxIcon } from "@/components/Icons";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const INBOX_PATH = "M3 13h5l1.5 3h5L16 13h5";
const BELL_PATH = "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9";

// Extract a JSX opening tag starting at `start` (the "<"): scan to the
// first ">" that sits outside every {…} expression and string literal.
// A fixed character window can end mid-tag (a late prop then looks
// missing) or run past the tag's end; this follows the tag itself, so
// multi-line tags and props holding ternaries, arrow functions or a
// ">" inside a string cannot fool the census scans below.
const openingTag = (content: string, start: number): string => {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < content.length; i += 1) {
    const ch = content[i] ?? "";
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    else if (ch === ">" && depth === 0) return content.slice(start, i + 1);
  }
  return content.slice(start);
};

describe("PR-E EmptyState icon prop", () => {
  it("defaults to the inbox tray when no icon is given", () => {
    const html = renderToStaticMarkup(createElement(EmptyState, { line: "Nothing here." }));
    expect(html).toContain(INBOX_PATH);
    expect(html).toContain('class="empty"');
  });

  it("renders the given icon instead of the tray", () => {
    const html = renderToStaticMarkup(
      createElement(EmptyState, { line: "Nothing here.", icon: createElement(BellIcon, { size: 20 }) }),
    );
    expect(html).toContain(BELL_PATH);
    expect(html).not.toContain(INBOX_PATH);
  });

  it("keeps the tray as the component default in source", () => {
    expect(read("src/components/ui.tsx")).toContain("icon ?? <InboxIcon size={20} />");
    expect(renderToStaticMarkup(createElement(InboxIcon, { size: 20 }))).toContain(INBOX_PATH);
  });
});

describe("PR-E empty-state census — no surface left on the shared tray by accident", () => {
  const srcFiles = readdirSync(join(process.cwd(), "src"), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".tsx"));

  it("every <EmptyState> in src carries an explicit icon", () => {
    const offenders: string[] = [];
    let total = 0;
    for (const rel of srcFiles) {
      const content = readFileSync(join(process.cwd(), "src", rel), "utf8");
      let idx = content.indexOf("<EmptyState");
      while (idx !== -1) {
        total += 1;
        if (!openingTag(content, idx).includes("icon={")) offenders.push(`${rel} @${idx}`);
        idx = content.indexOf("<EmptyState", idx + 1);
      }
    }
    expect(total).toBeGreaterThanOrEqual(70);
    expect(offenders).toEqual([]);
  });

  it("every <RecordList> in src carries an explicit emptyIcon", () => {
    const offenders: string[] = [];
    let total = 0;
    for (const rel of srcFiles) {
      const content = readFileSync(join(process.cwd(), "src", rel), "utf8");
      let idx = content.indexOf("<RecordList");
      while (idx !== -1) {
        // "<RecordListView" is a different component (the settings
        // catalog's wrapper); its own inner <RecordList> is scanned
        // as a usage in its own right.
        const next = content[idx + "<RecordList".length] ?? "";
        if (!/[A-Za-z]/.test(next)) {
          total += 1;
          if (!openingTag(content, idx).includes("emptyIcon={")) offenders.push(`${rel} @${idx}`);
        }
        idx = content.indexOf("<RecordList", idx + 1);
      }
    }
    expect(total).toBeGreaterThanOrEqual(4);
    expect(offenders).toEqual([]);
  });

  it("pins the plan-named surfaces", () => {
    expect(read("src/app/(app)/reminders/page.tsx")).toContain("icon={<BellIcon size={20} />}");
    expect(read("src/app/(app)/cash/transfers/page.tsx")).toContain("icon={<SwapIcon size={20} />}");
    expect(read("src/app/(app)/store-orders/page.tsx")).toContain("icon={<CartIcon size={20} />}");
    expect(read("src/components/books/BooksRegisterTable.tsx")).toContain("icon={<BookIcon size={20} />}");
  });

  it("adds the swap-arrows glyph to the app's own icon set (no new library)", () => {
    expect(read("src/components/Icons.tsx")).toContain("export const SwapIcon");
    expect(read("src/app/(app)/cash/transfers/page.tsx")).toContain("SwapIcon");
  });

  it("RecordList forwards emptyIcon and its callers pass one", () => {
    expect(read("src/components/RecordList.tsx")).toContain("icon={emptyIcon}");
    expect(read("src/app/(app)/customers/page.tsx")).toContain("emptyIcon={<UsersIcon size={20} />}");
    expect(read("src/app/(app)/suppliers/page.tsx")).toContain("emptyIcon={<TruckIcon size={20} />}");
    expect(read("src/components/TransactionsTab.tsx")).toContain("emptyIcon={<FileIcon size={20} />}");
    expect(read("src/lib/settings/catalog/render.tsx")).toContain("emptyIcon={<GearIcon size={20} />}");
  });
});
