/**
 * PR-E — Messages page regrouping pins.
 *
 * The two Messages cards used to open with their long explanations,
 * pushing the controls below the text. PR-E puts a one-line summary
 * first in each card, keeps the controls (checkboxes — the control
 * type does not change) right under it, and moves the full
 * explanation below the controls. These pins lock the ordering and
 * the unchanged form bindings (names + defaultChecked sources), so
 * the regroup can never silently change behaviour; the lived
 * toggle → save → reload proof runs against the local instance.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const page = readFileSync(join(process.cwd(), "src/app/(app)/messages/page.tsx"), "utf8");
const at = (needle: string) => page.indexOf(needle);

describe("PR-E Messages regrouping", () => {
  it("order-text card: summary first, checkboxes next, explanation below the save button", () => {
    const summary = at("Choose which order events send a short text to the customer.");
    const firstCheckbox = at('name="orderTextsEnabled"');
    const saveButton = at("Save order text toggles");
    const explanation = at("Short UniSMS texts, sender");
    expect(summary).toBeGreaterThan(-1);
    expect(summary).toBeLessThan(firstCheckbox);
    expect(firstCheckbox).toBeLessThan(saveButton);
    expect(saveButton).toBeLessThan(explanation);
  });

  it("export card: summary first, download next, detail below — download stays labelled", () => {
    const summary = at("Download a CSV of the contacts who opted in to marketing email or SMS.");
    const download = at('href="/messages/export"');
    const detail = at("CSV of opted-in contacts only");
    expect(summary).toBeGreaterThan(-1);
    expect(summary).toBeLessThan(download);
    expect(download).toBeLessThan(detail);
    expect(page).toContain("Download opted-in contacts (CSV)");
  });

  it("controls stay checkboxes with unchanged names and saved-value bindings", () => {
    expect(page).toContain('name="orderTextsEnabled"');
    expect(page).toContain("defaultChecked={t.orderTextsEnabled}");
    expect(page).toContain('name="orderConfirmed"');
    expect(page).toContain("defaultChecked={t.orderConfirmed}");
    expect(page).toContain('name="orderDelivered"');
    expect(page).toContain("defaultChecked={t.orderDelivered}");
    expect(page).toContain('name="orderPayment"');
    expect(page).toContain("defaultChecked={t.orderPayment}");
    expect(page.match(/type="checkbox"/g)).toHaveLength(4);
    expect(page).toContain("saveOrderTextTogglesFormAction");
  });

  it("the messages log empty state takes the mail glyph", () => {
    expect(page).toContain("icon={<MailIcon size={20} />}");
  });
});
