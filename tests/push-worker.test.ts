import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Phase 3 P3-E (#64/#65): the service worker half of Web Push. The
// worker is the last place record data could leak into a lock screen,
// so these pins hold it to the payload contract: it reads ONLY the
// five payload fields the server sends (title, body, url, section,
// badge), shows the notification from them, mirrors the badge count
// onto the app icon, and opens the payload's own section link on tap.

const sw = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
// Executable code only: the header comment explains the privacy rule
// in prose (it names what must never appear); the pins below judge
// what the worker actually does.
const code = sw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("push service worker", () => {
  it("handles push and notification clicks", () => {
    expect(sw).toContain('addEventListener("push"');
    expect(sw).toContain('addEventListener("notificationclick"');
    expect(sw).toContain("showNotification");
  });

  it("reads only the five payload fields — no record data exists to show", () => {
    for (const field of ["data.title", "data.body", "data.url", "data.section", "data.badge"]) {
      expect(code).toContain(field);
    }
    // Nothing else is read off the payload variable, ever (the
    // lookbehind keeps event.data / notification.data out of the scan).
    const reads = [...code.matchAll(/(?<![\w.])data\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(reads)).toEqual(new Set(["title", "body", "url", "section", "badge"]));
  });

  it("mirrors the payload badge count onto the app icon (#65)", () => {
    expect(sw).toContain("setAppBadge");
    expect(sw).toContain("clearAppBadge");
  });

  it("opens the payload's section link when the notification is tapped", () => {
    expect(sw).toContain("clients.openWindow");
    expect(sw).toContain("notification.close()");
  });

  it("never renders money or customer wording itself", () => {
    expect(code).not.toMatch(/customer/i);
    expect(code).not.toMatch(/amount|₱|\bPHP\b/);
  });
});
