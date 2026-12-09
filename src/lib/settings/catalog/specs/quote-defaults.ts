/**
 * Spec — settings.quote-terms.quote-defaults (plan §6.4; Settings
 * PR 10 consistency sweep).
 *
 * The Quote defaults card is the Quote terms section's last
 * conventional card: PR 7 gave it the quote-terms field (O4's single
 * home) in the conventional field array, and PR 8 spec-rendered its
 * two sibling cards. PR 10's sweep (§8 PR 10 row: "FormActions
 * pattern confirmed everywhere, final spacing pass") converts it so
 * every SettingsForm card renders from a spec, and the card gains
 * its StickySaveBar (O1) — "Saves Quote defaults only" — losing the
 * top save button (R-O1).
 *
 * The quoteTerms field shows the EFFECTIVE text (the quotes home, or
 * the legacy print leaf until the move completes — defaultQuoteTerms
 * Text): the model builder (quote-terms-model.ts) receives the
 * effective string from the page, exactly the value the conventional
 * field array carried. Saving posts it back to the home; the quotes
 * save's handling of the legacy leaf is the action's existing
 * behaviour, unchanged.
 *
 * Deliberate delta, named: the conventional textarea was a fixed
 * rows=3 box; the spec's LinesField fits its content (the §5 #21
 * fix). Height is not a posted value; the posted text is
 * byte-identical, and the parity goldens pin it.
 *
 * Save-scope check (§8): "Saves Quote defaults only" ↔
 * saveSettingsAction('quotes') writes the `quotes` key only; its
 * parser reads defaultValidityDays + quoteTerms plus baseVersionId.
 */

import type { SurfaceSpec } from "../catalog";

export const QUOTE_DEFAULTS_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.quote-terms.quote-defaults",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Quote defaults" },
      children: ["f-defaultValidityDays", "f-quoteTerms", "save"],
    },
    {
      id: "f-defaultValidityDays",
      component: "FieldRow",
      props: {
        label: "Quotes are valid for",
        error: { path: "/errors/defaultValidityDays" },
      },
      children: ["f-defaultValidityDays-in"],
    },
    {
      id: "f-defaultValidityDays-in",
      component: "NumberField",
      props: {
        name: "defaultValidityDays",
        value: { path: "/quotes/defaultValidityDays" },
        suffix: "days",
      },
    },
    {
      id: "f-quoteTerms",
      component: "FieldRow",
      props: {
        label: "Default quote terms & conditions",
        full: true,
        error: { path: "/errors/quoteTerms" },
      },
      children: ["f-quoteTerms-in"],
    },
    {
      id: "f-quoteTerms-in",
      component: "LinesField",
      props: { name: "quoteTerms", value: { path: "/quotes/quoteTerms" } },
    },
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Quote defaults only", action: "quotes.save" },
    },
  ],
  dataModel: {
    quotes: { path: "/quotes" },
    errors: { path: "/errors" },
  },
  actions: {
    "quotes.save": { handler: "saveSettingsAction('quotes') (existing)" },
  },
};

/**
 * The spec as the settings page renders it: SettingsForm owns the
 * card chrome and title, so the tab spec omits the SettingsCard node
 * (the LISTS_TAB_SPEC precedent).
 */
export const QUOTE_DEFAULTS_TAB_SPEC: SurfaceSpec = {
  ...QUOTE_DEFAULTS_SPEC,
  components: QUOTE_DEFAULTS_SPEC.components.filter((c) => c.id !== "card"),
};
