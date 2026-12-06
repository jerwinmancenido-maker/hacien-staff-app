import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Finding 1669 (Release 22 task B3): on the Customers tile grid at 1280px,
 * the seed's unbroken 90-character customer name measured 681px wide inside
 * a 296px tile — .tile-title had no unbroken-string handling
 * (overflow-wrap: normal by default), so the title ran across the next
 * tile, the tile's scrollWidth ballooned (785 vs clientWidth 294) and the
 * row-menu was dragged out of the tile (x 814).
 *
 * Treatment (MASTER v1.5): names wrap, they are not truncated — the same
 * rule globals.css already states for cell copy and description titles
 * ("Never truncate cell copy with ellipsis", "No ellipsis — description
 * title wraps"). So .tile-title gains overflow-wrap: anywhere and must
 * never gain an ellipsis/line-clamp treatment.
 */
describe("tile titles wrap inside their tile — finding 1669", () => {
  const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
  const block = css.match(/\.tile-title\s*\{([^}]*)\}/)?.[1] ?? "";

  it("breaks unbroken strings inside the tile", () => {
    expect(block).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("keeps the full name visible — no truncation treatment", () => {
    expect(block).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(block).not.toMatch(/-webkit-line-clamp/);
    expect(block).not.toMatch(/white-space:\s*nowrap/);
  });

  it("is the class the RecordList tile view renders item titles with", () => {
    const rl = readFileSync(path.join(process.cwd(), "src/components/RecordList.tsx"), "utf8");
    expect(rl).toContain('<div className="tile-title">{item.title}</div>');
  });
});
