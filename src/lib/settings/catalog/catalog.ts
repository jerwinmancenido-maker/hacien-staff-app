/**
 * Settings catalog — PR 0 spike subset.
 *
 * The catalog is the app's existing component library, named (A2UI rule 2:
 * a spec may only name components that exist here). This module carries
 * the six entries the §6.1 Users spec names; PR 1 registers the full
 * 32-entry catalog from the plan's §5. `protocolVersion` is pinned to
 * "1.0" — every spec carries the pin and the validator asserts it.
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

/** JSON-Schema-shaped prop schema (the subset the validator enforces). */
export type PropSchema = {
  type: "string" | "number" | "boolean" | "array" | "object" | "binding";
  required?: boolean;
  items?: PropSchema;
  properties?: Record<string, PropSchema>;
};

export type CatalogEntry = {
  props: Record<string, PropSchema>;
  /** May name child components (structure or a row template). */
  children?: boolean;
  /** Row-template entries are interpreted by their parent, never rendered standalone. */
  role?: "row-template";
};

const binding: PropSchema = { type: "binding" };
const str: PropSchema = { type: "string" };

export const SETTINGS_CATALOG: Record<string, CatalogEntry> = {
  SectionIntro: {
    props: {
      title: { ...str, required: true },
      help: str,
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
  RecordList: {
    props: {
      view: { ...binding, required: true },
      sortColumns: {
        type: "array",
        required: true,
        items: { type: "string" },
      },
    },
    children: true,
  },
  PrimaryCell: {
    role: "row-template",
    props: {
      name: { ...binding, required: true },
      email: { ...binding, required: true },
    },
    children: true,
  },
  ChipSet: {
    role: "row-template",
    props: {
      chips: { ...binding, required: true },
    },
    children: false,
  },
  RowMenu: {
    role: "row-template",
    props: {
      items: {
        type: "array",
        required: true,
        items: {
          type: "object",
          properties: {
            label: { type: "string", required: true },
            action: { type: "string" },
            danger: { type: "boolean" },
          },
        },
      },
    },
    children: false,
  },
};
