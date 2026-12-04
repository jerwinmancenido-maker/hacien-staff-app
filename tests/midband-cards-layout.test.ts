import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Step 5 task 7.6 (finding 1660): at 641-768px the SO and PO lists forced
// the full desktop table into the band - customer/supplier names crushed
// to 3-5 wrapped lines and the Progress column sat past the wrap's right
// edge. The designed treatment extends the lists' own phone-card layout
// through the band, opted into per list with .midband-cards on the wrap.
// These pins (on comment-stripped CSS) keep the band block scoped: only
// the two named lists carry the class, and the shared .phone-cards block
// stays at 640px so every other list is unchanged.

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const bandBlock = () => {
  const css = stripComments(read("src/app/globals.css"));
  const start = css.indexOf("@media (min-width: 641px) and (max-width: 768px)");
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, start + 6000);
};

describe("mid-band card lists - the band block", () => {
  it("globals.css carries the card block inside the 641-768px media query", () => {
    const block = bandBlock();
    expect(block).toContain(".midband-cards table.list {\n    min-width: 0;");
    expect(block).toContain(".midband-cards table.list thead {");
    expect(block).toContain("clip: rect(0, 0, 0, 0);");
    expect(block).toContain("grid-template-columns: minmax(0, 1fr) max-content;");
    expect(block).toContain("content: attr(data-label);");
  });

  it("lifts phone/tablet demotions inside band cards so no field is dropped", () => {
    const block = bandBlock();
    expect(block).toContain(".midband-cards table.list tbody td.col-phone-hide,");
    expect(block).toContain(".midband-cards table.list tbody td.col-tab-hide {");
    expect(block).toContain("max-width: none;");
  });

  it("the shared phone-cards block still keys on 640px", () => {
    const css = stripComments(read("src/app/globals.css"));
    const start = css.indexOf(".phone-cards table.list {");
    expect(start).toBeGreaterThan(-1);
    expect(css.slice(Math.max(0, start - 4000), start)).toContain("@media (max-width: 640px)");
  });
});

describe("mid-band card lists - converted surfaces", () => {
  it("the SO list opts into mid-band cards", () => {
    expect(read("src/app/(app)/sales-orders/page.tsx")).toContain('wrapClassName="so-list-table phone-cards midband-cards"');
  });

  it("the PO list opts into mid-band cards", () => {
    expect(read("src/app/(app)/purchase-orders/page.tsx")).toContain('wrapClassName="phone-cards midband-cards"');
  });

  it("no other list surface carries the mid-band class", () => {
    const others = [
      "src/app/(app)/quotes/page.tsx",
      "src/app/(app)/customers/page.tsx",
      "src/app/(app)/receiving/page.tsx",
      "src/app/(app)/items/page.tsx",
      "src/app/(app)/messages/page.tsx",
      "src/components/ContactsTable.tsx",
    ];
    for (const file of others) expect(read(file)).not.toContain("midband-cards");
  });
});
