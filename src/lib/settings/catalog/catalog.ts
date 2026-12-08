/**
 * Settings catalog — the full §5 census (PR 1; PR 0 proved the shape
 * on the Users spike subset).
 *
 * The catalog is the app's existing component library, named (A2UI
 * rule 2: a spec may only name components that exist here). PR 1
 * registers all 32 entries from the plan's §5 — the 25 existing
 * patterns and the 7 new ones (StickySaveBar, FormActions, InlineNote,
 * MoneyField, MaskedField, LinkedGroupToggle, DiffRow) — each with the
 * prop schema the validator enforces. Chips and menu items are DATA
 * carried by ChipSet's / RowMenu's `items` bindings (§5 #27/#29,
 * §6.1), not components; a spec's form element is the host's (a
 * SettingsCard plus its save bar implies it — §6.2/§6.3 carry no form
 * node). `protocolVersion` is pinned to "1.0" — every spec carries
 * the pin and the validator asserts it.
 *
 * Styling is never a prop — the app owns every class (A2UI rule 3;
 * MASTER v1.5 governs the look). Two §5 descriptive capabilities are
 * deliberately NOT catalogued as spec props: DataTable's column
 * `className` and `wrapClassName`. §5's props column describes the
 * React component's full capability; the catalog governs what a SPEC
 * may carry, and a class name in a spec is spec-carried styling — the
 * validator's denylist rejects those keys wherever they appear,
 * including inside a columns array.
 *
 * Host-owned surface state (debt (a), PR #538 — decided here): a
 * list's view mode and its rows' fields (id, href, meta, sortValues,
 * inactive) are NOT spec data. RecordList resolves the view itself
 * (URL param > per-user preference > "a") and consumes rows in its
 * own documented RecordItem shape; the catalog therefore declares
 * RecordList's `view` and `items` as bindings the HOST satisfies by
 * convention, and the renderer passes host rows through untouched.
 * The same family covers StickySaveBar's dirty state: it is the
 * enclosing form's own state, tracked by the component (plan §9.5),
 * never a data-model value — its `dirtyPath` prop exists only so a
 * spec may NAME the state; the component does not read the model
 * for it.
 *
 * Field names (§6.3): a field's posted name composes from its
 * enclosing FieldGroup — the group's root path minus its first
 * segment, dotted, plus the field's own `name` ("salesInvoice" +
 * "atpNo" posts as "salesInvoice.atpNo", the real booklet form's
 * name). Outside a group the name posts as written.
 */

export const PROTOCOL_VERSION = "1.0";

/** A data-model binding: `{ "path": "/users/items/*\/name" }`. */
export type Binding = { path: string };

export type PropValue =
  | string
  | number
  | boolean
  | Binding
  | PropValue[]
  | { [key: string]: PropValue };

export type SpecComponent = {
  id: string;
  component: string;
  props?: Record<string, PropValue>;
  children?: string[];
};

export type SurfaceSpec = {
  protocolVersion: string;
  surface: string;
  components: SpecComponent[];
  dataModel: Record<string, { path: string }>;
  actions: Record<string, { handler: string }>;
};

/**
 * JSON-Schema-shaped prop schema (the subset the validator enforces).
 * Two flags extend the plain shape:
 * - `allowBinding`: a literal-typed prop that may instead carry a
 *   Binding (a value the data model owns — SelectField options,
 *   MaskedField's masked value, a SectionIntro title).
 * - `actionRef`: a string prop whose value NAMES an action; the
 *   validator checks it against the spec's declared actions. This is
 *   how action references are recognised — by schema, never by
 *   scanning props for a key that happens to be called "action".
 */
export type PropSchema = {
  type: "string" | "number" | "boolean" | "array" | "object" | "binding";
  required?: boolean;
  items?: PropSchema;
  properties?: Record<string, PropSchema>;
  enum?: readonly string[];
  allowBinding?: boolean;
  actionRef?: boolean;
};

export type CatalogEntry = {
  props: Record<string, PropSchema>;
  /** May name child components (structure or a row template). */
  children?: boolean;
  /** Row-template entries are interpreted by their parent, never rendered standalone. */
  role?: "row-template";
  /** A row template's only lawful parent component. */
  templateParent?: string;
  /** When children are allowed, the component names they may take. */
  childComponents?: readonly string[];
  /** A child component this entry must carry (a list its row template). */
  requiresChild?: string;
};

const binding: PropSchema = { type: "binding" };
const str: PropSchema = { type: "string" };
const num: PropSchema = { type: "number" };
const bool: PropSchema = { type: "boolean" };
const action: PropSchema = { type: "string", actionRef: true };
const stringArray: PropSchema = { type: "array", items: { type: "string" } };

export const SETTINGS_CATALOG: Record<string, CatalogEntry> = {
  // ---- Buttons (§5 #1–#6) ---------------------------------------------
  PrimaryButton: {
    props: {
      label: { ...str, required: true },
      action,
      busy: binding,
    },
  },
  SmallButton: {
    props: {
      label: { ...str, required: true },
      action,
    },
  },
  SecondaryButton: {
    props: {
      label: { ...str, required: true },
      action,
    },
  },
  DestructiveButton: {
    props: {
      label: { ...str, required: true },
      action,
      confirm: str,
    },
  },
  StickySaveBar: {
    props: {
      scopeLabel: { ...str, required: true },
      action,
      dirtyPath: binding,
    },
  },
  FormActions: {
    props: {
      submitLabel: { ...str, required: true },
      submitAction: action,
      cancelAction: action,
    },
  },
  // ---- Shell (§5 #7–#14) ------------------------------------------------
  SettingsShell: {
    props: {
      versionLine: { ...str, required: true },
      sections: binding,
    },
    children: true,
  },
  SectionNav: {
    props: {
      items: { ...binding, required: true },
      activeKey: { ...binding, required: true },
    },
  },
  SectionIntro: {
    props: {
      title: { ...str, required: true, allowBinding: true },
      help: { ...str, allowBinding: true },
    },
    children: false,
  },
  SettingsCard: {
    props: {
      title: { ...str, required: true },
      scopeNote: str,
    },
    children: true,
  },
  FieldGroup: {
    props: {
      // A path STRING ("/booklet/salesInvoice", §6.3), not a binding
      // object: it names the group's root in the data model, and the
      // validator checks it against the declared model paths.
      root: { ...str, required: true },
      legend: str,
    },
    children: true,
  },
  CollapsiblePanel: {
    props: {
      title: { ...str, required: true },
      summaryHint: str,
      expanded: binding,
    },
    children: true,
  },
  BreadcrumbTrail: {
    props: {
      crumbs: { ...binding, required: true },
    },
  },
  InlineNote: {
    props: {
      text: { ...str, required: true, allowBinding: true },
    },
  },
  // ---- Fields (§5 #15–#24) ----------------------------------------------
  FieldRow: {
    props: {
      label: { ...str, required: true },
      // The app Field component's `full` (form-grid span) — the same
      // span FieldSpec.full expresses on the conventional form.
      full: bool,
      hint: str,
      error: { ...str, allowBinding: true },
    },
    children: true,
  },
  TextField: {
    props: {
      name: { ...str, required: true },
      value: binding,
      placeholder: str,
      formatHint: str,
    },
  },
  NumberField: {
    props: {
      name: { ...str, required: true },
      value: binding,
      prefix: str,
      suffix: str,
      min: num,
    },
  },
  MoneyField: {
    props: {
      name: { ...str, required: true },
      value: { ...binding, required: true },
      currency: { ...str, enum: ["PHP"] },
    },
  },
  SelectField: {
    props: {
      name: { ...str, required: true },
      value: binding,
      options: {
        type: "array",
        allowBinding: true,
        items: {
          type: "object",
          properties: {
            value: { type: "string", required: true },
            label: { type: "string", required: true },
          },
        },
      },
      unsetLabel: str,
    },
  },
  ToggleRow: {
    props: {
      name: { ...str, required: true },
      label: { ...str, required: true },
      description: str,
      value: binding,
    },
  },
  LinesField: {
    props: {
      name: { ...str, required: true },
      value: binding,
      rows: num,
    },
  },
  FileInput: {
    props: {
      name: { ...str, required: true },
      accept: str,
      multiple: bool,
      required: bool,
      currentLabel: { ...str, allowBinding: true },
    },
  },
  MaskedField: {
    props: {
      name: { ...str, required: true },
      maskedValue: { ...str, required: true, allowBinding: true },
      revealable: bool,
    },
  },
  LinkedGroupToggle: {
    props: {
      label: { ...str, required: true },
      sourceGroup: { ...str, required: true },
      targetGroups: { ...stringArray, required: true },
      fields: { ...stringArray, required: true },
    },
  },
  // ---- Lists, tables, audit (§5 #25–#32) ---------------------------------
  DataTable: {
    props: {
      columns: {
        type: "array",
        required: true,
        items: {
          type: "object",
          properties: {
            key: { type: "string", required: true },
            label: { type: "string", required: true },
            numeric: { type: "boolean" },
            sortable: { type: "boolean" },
          },
        },
      },
      rows: binding,
      label: str,
      emptyText: str,
      stickyHeader: bool,
      blankKinds: {
        type: "object",
        properties: {
          unset: { type: "string" },
          notApplicable: { type: "string" },
        },
      },
    },
  },
  RecordList: {
    props: {
      view: { ...binding, required: true },
      items: binding,
      sortColumns: {
        type: "array",
        required: true,
        items: { type: "string" },
      },
    },
    children: true,
    childComponents: ["PrimaryCell"],
    requiresChild: "PrimaryCell",
  },
  PrimaryCell: {
    role: "row-template",
    templateParent: "RecordList",
    props: {
      name: { ...binding, required: true },
      email: { ...binding, required: true },
    },
    children: true,
    childComponents: ["ChipSet", "RowMenu"],
  },
  ChipSet: {
    role: "row-template",
    templateParent: "PrimaryCell",
    props: {
      chips: { ...binding, required: true },
    },
    children: false,
  },
  RowMenu: {
    role: "row-template",
    templateParent: "PrimaryCell",
    props: {
      items: {
        type: "array",
        required: true,
        allowBinding: true,
        items: {
          type: "object",
          properties: {
            label: { type: "string", required: true },
            action: { type: "string", actionRef: true },
            danger: { type: "boolean" },
            href: { type: "string" },
          },
        },
      },
    },
    children: false,
  },
  ListPager: {
    props: {
      page: { ...binding, required: true },
      totalPages: { ...binding, required: true },
      total: binding,
      noun: str,
      // A URL the jump form posts to and a "{page}" href template —
      // navigation data, not action references.
      jumpAction: { ...str, required: true },
      hrefFor: { ...str, required: true },
    },
  },
  DiffRow: {
    props: {
      fieldPath: { ...str, required: true },
      before: { ...binding, required: true },
      after: { ...binding, required: true },
      expandable: bool,
    },
  },
  PreviewPane: {
    props: {},
    children: true,
  },
};
