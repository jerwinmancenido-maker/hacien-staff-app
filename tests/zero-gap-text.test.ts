import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Step 5 task 7.4 (findings 1657, 1649) — zero-gap text family: adjacent
// inline elements rendered with NO gap, so two phrases read as one word:
//   (a) the notifications panel header "Phone alertsNot set up yet"
//       (.notif-panel-head spans in PushAlertsToggle), and
//   (b) the reset-password footer "Send a new linkBack to sign in"
//       (two adjacent <Link>s inside .auth-card .links).
// Both containers must carry a real flex gap (the app's spacing idiom:
// gap: calc(Npx * var(--ui-scale, 1)) — see .card-head).
const cssRaw = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, ""); // comment-stripped

function ruleBody(selector: string): string {
  const idx = css.indexOf(selector + " {");
  expect(idx, `selector ${selector} present`).toBeGreaterThanOrEqual(0);
  const end = css.indexOf("}", idx);
  return css.slice(idx, end);
}

describe("zero-gap text family — panel header and auth footer carry a real gap", () => {
  it(".notif-panel-head is flex with a gap, so 'Phone alerts' and its status read as separate words", () => {
    const body = ruleBody(".notif-panel-head");
    expect(body).toContain("display: flex");
    expect(body).toContain("gap: calc(8px * var(--ui-scale, 1))");
  });

  it(".auth-card .links is a centered flex row with a column gap, so adjacent auth links never touch", () => {
    const body = ruleBody(".auth-card .links");
    expect(body).toContain("display: flex");
    expect(body).toContain("justify-content: center");
    expect(body).toContain("gap: calc(4px * var(--ui-scale, 1)) calc(16px * var(--ui-scale, 1))");
  });

  it("the two reset-password footer links are still both present (the pair this gap separates)", () => {
    const page = readFileSync(join(process.cwd(), "src/app/reset-password/page.tsx"), "utf8");
    expect(page).toContain('<Link href="/forgot-password">Send a new link</Link>');
    expect(page).toContain('<Link href="/login">Back to sign in</Link>');
  });

  it("the panel header still renders the label and the not-set-up status as two separate spans", () => {
    const toggle = readFileSync(join(process.cwd(), "src/components/PushAlertsToggle.tsx"), "utf8");
    expect(toggle).toContain('<span className="small">Phone alerts</span>');
    expect(toggle).toContain('<span className="small faint">Not set up yet</span>');
  });
});
