/**
 * Spec — settings.print (plan §6.4; Settings PR 7).
 *
 * This spec is the card's DOCUMENT OF RECORD, not its renderer: the
 * Print & company card stays a bespoke host (PrintCompanyForm), and
 * PR 7 adopts the catalogue's StickySaveBar and MaskedField inside
 * it. Converting the card to SettingsForm spec mode would change
 * what its save does — one action writes TWO sections (company,
 * then print) with the logo upload and a live preview aside — and
 * plan §4/§8 hold save semantics fixed. The spec therefore records
 * the card's structure, bindings and actions exactly as the host
 * renders them; the foundation suite validates it like every other
 * spec.
 *
 * Named deltas from §6.4's drawing:
 * - Field placement: §6.4 draws the company TextFields as direct
 *   card children with only the logo inside the letterhead panel;
 *   the shipped card groups the company fields inside the
 *   "Company letterhead" panel. The spec follows the shipped card
 *   (§8's parity rule — the shipped shape wins, the booklet
 *   precedent).
 * - Summary hints: CollapsiblePanel's summaryHint prop is a static
 *   string, but this card's hints are computed by the host from the
 *   values it holds (logo/contact presence, paper size, notes set
 *   or not, account counts) — a static string would be wrong for
 *   some settings. The panels below carry no summaryHint; the
 *   host computes the real ones (PrintCompanyForm).
 * - The address is a LinesField (rows 3): the shipped field is a
 *   plain multi-line textarea posting one string.
 *
 * O4 (PR 7): the quoteTerms field is GONE from the "Quote /
 * delivery notes" panel — the default quote terms text moved to
 * its single home in the Quote terms section (quotes.quoteTerms;
 * readers use defaultQuoteTermsText, which falls back to the legacy
 * print leaf for snapshots pinned before the move). The panel keeps
 * deliveryNotes and warrantyNotes, whose print fallbacks are their
 * own slots.
 *
 * Masking (plan §4): the host receives the print section REDACTED
 * (redactPrintForForm) plus one mask per account — the /masks root
 * below is that prop. A stored full number renders as a MaskedField
 * (maskedValue bound to the row's mask); the full value is fetched
 * only through the print.revealAccountNumber action (audited). The
 * spec draws the first bank and first e-wallet rows; the host
 * repeats the row per stored account (max 5 each).
 *
 * Save-scope check (§8): scopeLabel "Saves Print & company only" ↔
 * savePrintCompanyAction saves the company section (its parser's
 * fields + the logo key) and then the print section (built by
 * printSectionValueFromForm, which preserves the two field kinds
 * the form deliberately does not post: the legacy quoteTerms leaf
 * and an unrevealed account's full number).
 */

import type { SurfaceSpec } from "../catalog";

export const PRINT_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.print",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Print & company details" },
      children: ["p-letterhead", "p-paper", "p-notes", "p-payment", "preview", "save"],
    },
    {
      id: "p-letterhead",
      component: "CollapsiblePanel",
      props: { title: "Company letterhead" },
      children: [
        "f-name",
        "f-tradeName",
        "f-tin",
        "f-address",
        "f-phone",
        "f-email",
        "f-website",
        "logo",
        "removeLogo",
      ],
    },
    {
      id: "f-name",
      component: "TextField",
      props: { name: "name", value: { path: "/company/name" } },
    },
    {
      id: "f-tradeName",
      component: "TextField",
      props: { name: "tradeName", value: { path: "/company/tradeName" } },
    },
    {
      id: "f-tin",
      component: "TextField",
      props: { name: "tin", value: { path: "/company/tin" }, formatHint: "000-000-000-000" },
    },
    {
      id: "f-address",
      component: "LinesField",
      props: { name: "address", value: { path: "/company/address" }, rows: 3 },
    },
    {
      id: "f-phone",
      component: "TextField",
      props: { name: "phone", value: { path: "/company/phone" } },
    },
    {
      id: "f-email",
      component: "TextField",
      props: { name: "email", value: { path: "/company/email" } },
    },
    {
      id: "f-website",
      component: "TextField",
      props: { name: "website", value: { path: "/company/website" } },
    },
    {
      id: "logo",
      component: "FileInput",
      props: { name: "logo", accept: "image/png,image/jpeg,image/webp" },
    },
    {
      id: "removeLogo",
      component: "ToggleRow",
      props: { name: "removeLogo", label: "Remove the saved logo" },
    },
    {
      id: "p-paper",
      component: "CollapsiblePanel",
      props: { title: "Paper & tax notes" },
      children: ["paperSize", "rrCosts"],
    },
    {
      id: "paperSize",
      component: "SelectField",
      props: {
        name: "paperSize",
        value: { path: "/print/paperSize" },
        options: [
          { value: "A4", label: "A4 (default)" },
          { value: "Letter", label: "Letter" },
        ],
      },
    },
    {
      id: "rrCosts",
      component: "ToggleRow",
      props: {
        name: "showReceivingReportCosts",
        label: "Show costs on receiving report prints (internal copies)",
        value: { path: "/print/showReceivingReportCosts" },
      },
    },
    {
      id: "p-notes",
      component: "CollapsiblePanel",
      props: { title: "Quote / delivery notes" },
      children: ["deliveryNotes", "warrantyNotes"],
    },
    {
      id: "deliveryNotes",
      component: "LinesField",
      props: { name: "deliveryNotes", value: { path: "/print/deliveryNotes" }, rows: 2 },
    },
    {
      id: "warrantyNotes",
      component: "LinesField",
      props: { name: "warrantyNotes", value: { path: "/print/warrantyNotes" }, rows: 2 },
    },
    {
      id: "p-payment",
      component: "CollapsiblePanel",
      props: { title: "Payment instructions" },
      children: ["bankNumber", "walletNumber"],
    },
    {
      id: "bankNumber",
      component: "MaskedField",
      props: {
        name: "banks.0.accountNumberFull",
        maskedValue: { path: "/masks/banks/0" },
        revealable: true,
      },
    },
    {
      id: "walletNumber",
      component: "MaskedField",
      props: {
        name: "eWallets.0.accountNumberFull",
        maskedValue: { path: "/masks/eWallets/0" },
        revealable: true,
      },
    },
    {
      id: "preview",
      component: "PreviewPane",
      props: {},
      children: ["preview-note"],
    },
    {
      id: "preview-note",
      component: "InlineNote",
      props: {
        text: "Live preview: trade name, address, TIN, contact line and paper size, updating as the letterhead fields are edited (host-rendered, read-only).",
      },
    },
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Print & company only", action: "print.save" },
    },
  ],
  dataModel: {
    company: { path: "/company" },
    print: { path: "/print" },
    masks: { path: "/masks" },
  },
  actions: {
    "print.save": { handler: "savePrintCompanyAction (existing)" },
    "print.revealAccountNumber": { handler: "revealAccountNumberAction (PR 7, audited)" },
  },
};
