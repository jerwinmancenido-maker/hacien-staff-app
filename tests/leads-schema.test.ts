import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatDocNumber, seriesYear } from "@/lib/documents/series";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import { NUMBERED_DOCS, settingsValueFromForm } from "@/lib/settings/form";
import { settingsSchema, settingsSections, type Settings } from "@/lib/settings/schema";
import {
  getSettingsSnapshot,
  type SettingsStore,
  type SettingsVersionRecord,
} from "@/lib/settings/service";

/**
 * Leads intake PR 1 — schema + numbering pins: the LEAD series exists with
 * the plan's format (prefix LEAD, padding 6, yearly reset), the settings
 * schema round-trips it, a pre-change stored snapshot (no numbering.lead)
 * still resolves it through the loader's default merge, the numbering
 * settings form carries the new key, and the migration is additive only.
 */

const read = (rel: string) => readFileSync(path.resolve(__dirname, "..", rel), "utf8");

describe("LEAD numbering default", () => {
  it("seeds prefix LEAD, padding 6, yearly reset", () => {
    expect(DEFAULT_SETTINGS.numbering.lead).toEqual({ prefix: "LEAD", padding: 6, resetYearly: true });
  });

  it("formats LEAD-YYYY-NNNNNN and resets per year", () => {
    const fmt = DEFAULT_SETTINGS.numbering.lead;
    expect(formatDocNumber(fmt, 2026, 1)).toBe("LEAD-2026-000001");
    expect(formatDocNumber(fmt, 2026, 123456)).toBe("LEAD-2026-123456");
    expect(seriesYear(fmt, 2027)).toBe(2027);
  });
});

describe("settings schema", () => {
  it("round-trips the defaults with the lead format intact", () => {
    const parsed = settingsSchema.parse(structuredClone(DEFAULT_SETTINGS));
    expect(parsed.numbering.lead).toEqual({ prefix: "LEAD", padding: 6, resetYearly: true });
  });

  it("resolves the LEAD format for a pre-change snapshot without numbering.lead", async () => {
    // A SettingsVersion stored before this PR has no `lead` key at all.
    const oldData = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>;
    const oldNumbering = { ...(oldData.numbering as Record<string, unknown>) };
    delete oldNumbering.lead;
    oldData.numbering = oldNumbering;

    const rows: SettingsVersionRecord[] = [
      {
        id: "v1",
        version: 1,
        data: oldData as unknown as Settings,
        changedKey: null,
        before: null,
        after: null,
        effectiveFrom: new Date(Date.UTC(2026, 9, 1)),
        createdById: null,
      },
    ];
    const store: SettingsStore = {
      async latest() {
        return rows[0] ?? null;
      },
      async byId(id) {
        return rows.find((r) => r.id === id) ?? null;
      },
      async create() {
        throw new Error("not used");
      },
    };

    const snap = await getSettingsSnapshot(store);
    expect(snap.settings.numbering.lead).toEqual({ prefix: "LEAD", padding: 6, resetYearly: true });
  });

  it("the numbering form value carries the lead key the schema requires", () => {
    expect(NUMBERED_DOCS.map((d) => d.key)).toContain("lead");
    const values: Record<string, string> = {};
    for (const d of NUMBERED_DOCS) {
      const fmt = DEFAULT_SETTINGS.numbering[d.key];
      values[`${d.key}.prefix`] = fmt.prefix;
      values[`${d.key}.padding`] = String(fmt.padding);
      values[`${d.key}.resetYearly`] = fmt.resetYearly ? "on" : "";
    }
    const value = settingsValueFromForm("numbering", (name) => values[name] ?? null);
    const parsed = settingsSections.numbering.parse(value);
    expect(parsed.lead).toEqual({ prefix: "LEAD", padding: 6, resetYearly: true });
  });
});

describe("lead schema + migration pins", () => {
  it("the Prisma schema carries DocType.LEAD and the Lead models", () => {
    const schema = read("prisma/schema.prisma");
    expect(schema).toContain("model Lead {");
    expect(schema).toContain("model LeadStatusEvent {");
    expect(schema).toContain("NEEDS_CLARIFICATION");
    const docType = schema.slice(schema.indexOf("enum DocType"), schema.indexOf("model DocumentSeries"));
    expect(docType).toContain("LEAD");
  });

  it("visitor-text columns hold the website's 600-char standard cap", () => {
    // Cold-review M1: phone / tin / targetDate at 64/191 would 500 a lead the
    // website's own validator accepted at the 600 standard cap.
    const sql = read("prisma/migrations/20261206183000_add_lead_tables/migration.sql");
    for (const col of ["phone", "tin", "targetDate", "name", "companyName", "email"]) {
      const width = col === "email" ? 254 : 600;
      expect(sql).toContain(`\`${col}\` VARCHAR(${width})`);
    }
  });

  it("the migration is additive only (enum append + two new tables)", () => {
    const sql = read("prisma/migrations/20261206183000_add_lead_tables/migration.sql");
    expect(sql).toContain("CREATE TABLE `Lead`");
    expect(sql).toContain("CREATE TABLE `LeadStatusEvent`");
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).not.toContain("DROP COLUMN");
    // No data statements at statement level (FK "ON UPDATE CASCADE" is fine).
    expect(sql).not.toMatch(/^UPDATE /m);
    expect(sql).not.toMatch(/^DELETE /m);
    expect(sql).not.toMatch(/^INSERT /m);
  });
});
