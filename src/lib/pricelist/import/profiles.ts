/**
 * Layout profiles — full-scope staging plan §3.8 + §4.1.1.
 *
 * The corpus's sheets fall into seven layout profiles. A profile is
 * DATA, declared here once: where a row's model comes from, and
 * which section labels are unit sections (the row's own product is
 * the model) versus compatibility sections (the row's product FITS
 * the model). The parser never grows a per-sheet special case: a
 * sheet whose layout matches no profile is a named exception that
 * waits for a plan amendment adding its profile (§3.8's bar).
 *
 * P1 owns this data and pins it in fixtures against the real
 * workbooks. The identity derivation that consumes the section
 * classes (the §4.1.1 modelKey scoping) is P2's build; P1's parser
 * captures the components — model, configuration, section — that
 * the derivation reads.
 */
export type LayoutProfileId =
  | "laser"
  | "copier-consumables"
  | "configurator"
  | "lfp"
  | "scanners"
  | "server-block"
  | "wsi-summary";

/** A staged row's class under its sheet's layout profile (§4.1.1):
 * "unit" — the row's own product IS the model it carries (main units,
 * printers, scanners, standalone products), so the model may enter
 * the row's identity where the folded-code scoping scopes it in;
 * "compatibility" — the row's product FITS the model it carries
 * (accessories, CALs, options, consumables on a model's sheet), so
 * the model is context and never identity. The derivation lives in
 * identity.ts (slice P2); this type lives here because the class is
 * a function of profile data. */
export type RowClass = "unit" | "compatibility";

/** Case-insensitive substring match of a section label against a
 * profile's label list (the profiles' own matching rule). */
export function sectionMatchesLabels(section: string, labels: readonly string[]): boolean {
  const hay = section.toLowerCase();
  return labels.some((label) => hay.includes(label.toLowerCase()));
}

/** Where a staged row's `model` value comes from when the sheet
 * carries no MODEL column of its own (§3.1's capture sources):
 * - "column": a MODEL column or nothing — the value is the column's.
 * - "sheetTitle": the model family the sheet itself is titled for
 *   (configurator sheets: "iF 1440", "iF C5150,C5160,C5170") — for
 *   unit rows it is the product's model family; for accessory rows
 *   it is compatibility context (§4.1.1).
 * - "firstLineOfName": embedded in the first line of the
 *   description text (Dell server sheets: the "210-xxxx" model SKU
 *   line, or the "DellEMC PowerEdge® …" line that leads a code-less
 *   unit's description). */
export type ModelSource = "column" | "sheetTitle" | "firstLineOfName";

export interface LayoutProfile {
  id: LayoutProfileId;
  /** The profile's name as §3.8 states it. */
  label: string;
  modelSource: ModelSource;
  /** The class of a whole dedicated sheet, where the sheet's own
   * structure decides it (§4.1.1: "on dedicated sheets the profile
   * declares the whole sheet's class"). "mixed" = the section
   * patterns below decide per block. */
  sheetClass: "unit" | "compatibility" | "mixed";
  /** Section labels (matched case-insensitively, as substrings)
   * that open a UNIT block: rows under them are the model itself. */
  unitSectionLabels: readonly string[];
  /** Section labels that open a COMPATIBILITY block: rows under
   * them fit the model; the model is context, never identity. */
  compatibilitySectionLabels: readonly string[];
  /** Whether this profile's compatibility rows are unit OPTIONS
   * (full-scope plan §7.4/§8, slice P2-O): they belong to the unit
   * whose sheet carries them and land in Phase B as option
   * products with unit links — never as standalone listings.
   * Only server-block: one sheet is one server model and its
   * compatibility blocks are that model's options. Every other
   * profile's compatibility rows are standalone products in their
   * own right (Canon accessories, consumables) and land in
   * Phase A like any other listing. */
  compatibilityRowsAreOptions: boolean;
  /** Whether a band's super-header row may carry the block's
   * title in its first cell (slice P3-F, classification report
   * divergence F1). On the Canon configurator/ACC layout the
   * FIRST block's title row doubles as the band's tier row —
   * "Hardware Accessories" printed over the price columns'
   * tier labels — so no lone-cell section row ever opens that
   * block, and without this capture its rows staged with no
   * section at all and defaulted to unit class, splitting one
   * accessory product into one identity per ACC sheet title.
   * When true, the parser takes the section from the band's
   * LOCAL super-header first cell at a band adoption when no
   * lone-cell section was set in the gap (the later blocks'
   * lone-cell titles keep precedence — they are the same
   * mechanism in its other position). Only configurator: the
   * other profiles' super-headers carry no block titles. */
  superHeaderCarriesBlockTitle: boolean;
}

export const LAYOUT_PROFILES: Record<LayoutProfileId, LayoutProfile> = {
  laser: {
    id: "laser",
    label: "Canon laser (SS HW / SS CONS / SS ACCESSORIES)",
    modelSource: "column",
    sheetClass: "mixed",
    // SS HW's single-cell rows are product-segment blocks of units
    // ("MONOCHROME SFP (A4)", "COLOR MFP MACHINE", …).
    unitSectionLabels: ["SFP", "MFP"],
    // SS CONS's one section is the consumables block; SS
    // ACCESSORIES' sections name accessory families.
    compatibilitySectionLabels: ["CONSUMABLES", "ACCESSORIES", "MEMORY MODULES"],
    compatibilityRowsAreOptions: false,
    superHeaderCarriesBlockTitle: false,
  },
  "copier-consumables": {
    id: "copier-consumables",
    label: "Canon copier consumables (CS CONS)",
    modelSource: "column",
    // The whole sheet is toner/drum for machines named in its
    // Description column — compatibility data (§4.1.1); the sheet
    // carries no MODEL column, so staged model stays null and the
    // compatibility text is not a capture field (plan §3.1).
    sheetClass: "compatibility",
    unitSectionLabels: [],
    compatibilitySectionLabels: [],
    compatibilityRowsAreOptions: false,
    superHeaderCarriesBlockTitle: false,
  },
  configurator: {
    id: "configurator",
    label: "Canon copier configurator sheets (per-model / ACC)",
    modelSource: "sheetTitle",
    sheetClass: "mixed",
    // A model block's unit rows sit under its configuration labels
    // ("Single Tray Configuration", "2 Cassette Configuration", …).
    unitSectionLabels: ["Configuration"],
    // "Option" (singular) is deliberate: the real configurator sheets
    // title their accessory blocks "Print Option", "System Option",
    // "Accessibility Option", "Heater Option" (verified on the iF 1440
    // / iF C1333 / iR 2425 II sheets) — none contains the plural
    // "Options". No unit section carries "Option", so the singular
    // label cannot swallow a unit block.
    // "Spare" (slice P3-F, classification report divergence F1):
    // every ACC sheet and two series sheets (iF C3026 / iF C3150)
    // carry a "Replaceable / Spare Items" block — staple cartridges
    // and other parts that FIT the model. The label matched neither
    // list, so its rows defaulted to unit class and folded on the
    // sheet title like the first-block rows. The block is a
    // compatibility block by the plan's §4.1.1 definition; no unit
    // section carries "Spare".
    compatibilitySectionLabels: ["Consumables", "Accessories", "Software", "Licence", "License", "Options", "Option", "Spare"],
    compatibilityRowsAreOptions: false,
    // The first block's title sits in the first band's super-header
    // row (see the field's own comment); the multi-model (SL)
    // sheets' "Main Unit" super-header title is captured the same
    // way and is immediately superseded by the blocks' own
    // configuration section rows, so it never lands on a data row.
    // The parser also captures this profile's per-block model from
    // a unit block's speed-licence row (parse.ts, divergence F2).
    superHeaderCarriesBlockTitle: true,
  },
  lfp: {
    id: "lfp",
    label: "Canon large-format (two sub-tables)",
    modelSource: "column",
    sheetClass: "mixed",
    // The hardware sub-table's category rows name the series
    // configuration blocks; the model designation itself rides in
    // the Description text, which is the row's name (§3.1 lists no
    // text-extraction source for this family, so model stays null
    // unless a sheet carries a MODEL column).
    unitSectionLabels: ["Configuration"],
    compatibilitySectionLabels: ["Consumables"],
    compatibilityRowsAreOptions: false,
    superHeaderCarriesBlockTitle: false,
  },
  scanners: {
    id: "scanners",
    label: "Canon scanners (two-row price band)",
    modelSource: "column",
    // Standalone products throughout (the model designation rides
    // in the Description text, as for LFP); no folded codes exist
    // in this family, so no per-section scoping arises.
    sheetClass: "unit",
    unitSectionLabels: [],
    compatibilitySectionLabels: [],
    compatibilityRowsAreOptions: false,
    superHeaderCarriesBlockTitle: false,
  },
  "server-block": {
    id: "server-block",
    label: "Dell / Lenovo server-block sheets",
    modelSource: "firstLineOfName",
    // One sheet = one server model: its priced unit rows are the
    // model; its option rows are compatibility context. In-sheet
    // blocks (Dell's Custkit / WARRANTY headings) hold options.
    sheetClass: "mixed",
    unitSectionLabels: [],
    // The priced unit rows on a server sheet carry no section; the
    // option blocks carry category titles — on the real Dell sheets:
    // "HARD DRIVE", "MS WINDOWS R2 ROK", "NIC", "OPTICAL DRIVE",
    // "WARRANTY" (verified on the T160 / R470 sheets).
    // P2-O census extension (2026-12-15, all 15 Dell + Lenovo
    // sheets read row by row): the original list was verified on
    // the Dell sheets only, and Lenovo's option blocks — "Network
    // Adapter", "Optical Disk Drive(s)", "Mouse and Keyboard",
    // "Video Port", "Others", "SATA SSD", "SAS HDD", the hot-swap
    // HDD/SSD blocks, "Power Supply", "Power Cord" — plus two Dell
    // PSU blocks ("SECONDARY POWER SUPPLY", "POWER CUPPLY" [sic])
    // fell through to UNIT, which would have landed options as
    // standalone listings and broken the plan's committed counts
    // (161 option rows / 73 distinct options). The labels below are
    // substring matches, so the short forms cover the variants:
    // "Power" covers POWER SUPPLY / POWER CUPPLY / Power Cord;
    // "Optical" covers OPTICAL DRIVE / Optical Disk Drive(s);
    // "HDD" and "SSD" cover the drive blocks; "Network" covers
    // Network Adapter (Dell's "NIC" stands). Safety, verified on
    // the same census: every unit row's section on every server
    // sheet is either null (Dell units), a model/MTM title
    // ("Lenovo ThinkSystem SR630 V4", "ThinkSystem ST45 V3 AMD
    // EPYC 4XXX Series MTM 7DH5 (Tower)", …), the R360 unit's
    // polluted jumper-cord section text, or the Lenovo ROK and
    // iSUPPORT sheets' "Windows Server ROK / CALS" (which must
    // stay unit so ROK/iSUPPORT remain standalone listings) —
    // none contains any of these labels. With the extension the
    // census foots exactly: 25 unit rows (Dell 11 + Lenovo 10 +
    // ROK 3 + iSUPPORT 1) and 161 compatibility rows.
    compatibilitySectionLabels: [
      "Custkit",
      "WARRANTY",
      "Options",
      "HARD DRIVE",
      "MS WINDOWS",
      "NIC",
      "OPTICAL DRIVE",
      "Power",
      "Optical",
      "HDD",
      "SSD",
      "Network",
      "Mouse and Keyboard",
      "Video Port",
      "Others",
    ],
    compatibilityRowsAreOptions: true,
    superHeaderCarriesBlockTitle: false,
  },
  "wsi-summary": {
    id: "wsi-summary",
    label: "WSI summary (two-row merged header)",
    modelSource: "column",
    sheetClass: "unit",
    unitSectionLabels: [],
    compatibilitySectionLabels: [],
    compatibilityRowsAreOptions: false,
    superHeaderCarriesBlockTitle: false,
  },
};

export function getLayoutProfile(id: LayoutProfileId): LayoutProfile {
  return LAYOUT_PROFILES[id];
}

export function isLayoutProfileId(value: string): value is LayoutProfileId {
  return Object.prototype.hasOwnProperty.call(LAYOUT_PROFILES, value);
}

/** The model a sheetTitle-source profile derives from the sheet's
 * own name: the workbook's sheet names carry the model family,
 * with a trailing speed-licence qualifier ("(SL)" / " SL") that is
 * a sheet grouping, not part of the model. Anything else in the
 * name is the family's own text and is kept verbatim. */
export function modelFromSheetTitle(sheetName: string): string {
  return sheetName.replace(/\s*\(SL\)\s*$/i, "").replace(/\s+SL$/i, "").trim();
}
