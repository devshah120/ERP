import type { ComputedField } from "./computed";

export type FieldType =
  | "text"
  | "textarea"
  | "number"
  | "money"
  | "email"
  | "tel"
  | "select"
  | "reference"
  | "checkbox"
  | "variants"
  | "date"
  | "lines"
  | "image"
  /** A list of ids picked with checkboxes from the `reference` master. */
  | "multiReference"
  /** Formatted text (HTML) typed in a word-processor-like editor; see `richText`. */
  | "richText";

/** One column of a "lines" field — a small inline table of sub-rows. */
export interface LineColumnConfig {
  name: string;
  label: string;
  type: "text" | "number" | "money" | "date" | "reference" | "variant" | "select";
  /** For "select": the fixed choices. For "reference": fixed choices listed before the master's. */
  options?: { value: string; label: string }[];
  /** For "reference": which master to load options from; `valueField` stores that field (e.g. "code") instead of the id. */
  reference?: { resource: string; labelField: string; valueField?: string };
  /** For "variant": the reference column whose item's SKUs to offer. */
  itemColumn?: string;
  required?: boolean;
  placeholder?: string;
  width?: string;
  defaultValue?: unknown;
}

/**
 * Where a document field appears on the entry form. Tabs exist only where
 * there is real content behind them — an empty tab is worse than no tab.
 */
export type DocumentFormTab = "addition" | "partner" | "other" | "additional";

export interface FieldConfig {
  /** Supports dot paths for nested values, e.g. "billingAddress.city". */
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  /**
   * For type "reference": which master to load options from. `url` loads from
   * another endpoint returning `{ items }` instead of the master; `defaultLabel`
   * preselects the option with that label on a new record. `detailField` adds
   * secondary text to each option (shown and searched), and `searchable`
   * renders a type-to-search box instead of a dropdown.
   */
  reference?: {
    resource: string;
    labelField: string;
    url?: string;
    defaultLabel?: string;
    detailField?: string;
    searchable?: boolean;
    /** Store this field of the chosen record (e.g. "code") instead of its id. */
    valueField?: string;
  };
  /** Sent even when blank, so clearing it on an edit reaches the server (e.g. unlinking a team member). */
  sendBlank?: boolean;
  /** Shown (and submitted) only when the signed-in user holds all of these permissions. */
  permissions?: string[];
  /**
   * For type "image": the photo is not part of the record's JSON. It is sent
   * to `url` (":id" = the record's id) as multipart "file" after the record is
   * saved, or DELETEd there when removed. `versionField` is the record field
   * that is set when a photo exists; it versions the image URL.
   */
  image?: {
    url: string;
    versionField: string;
    fallbackFrom?: string;
    /** "picture": a wide preview and "image" wording (letter headers, stamps), instead of a round photo. */
    kind?: "photo" | "picture";
  };
  /** For type "richText": which fields the editor's "Insert field" picker offers ("letter" = src/lib/hr/letterFields.ts). */
  richText?: { fields?: "letter" };
  /** For text fields: fill with a generated value on a new record and offer a "New" button. */
  generate?: "password";
  fullWidth?: boolean;
  defaultValue?: unknown;
  /** For type "lines": the sub-row columns. */
  columns?: LineColumnConfig[];
  /** For type "lines": label of the add-row button, e.g. "Add component". */
  addLabel?: string;
  /** For type "lines": rows can be moved up and down (their order is saved and used, e.g. a salary structure's heads). */
  reorderable?: boolean;
  /** Renders as a picker of the size/colour SKUs of the item chosen in this
   *  reference field (e.g. "outputItemId"). */
  variantOf?: string;
  /** Read-only value worked out from the rest of the form (e.g. a shift's hours from its times); never submitted. A name from COMPUTED_FIELDS, as configs must hold no functions. */
  compute?: ComputedField;
  /** Only show (and submit) this field while another field has one of these values. */
  showWhen?: { field: string; values: string[] };

  /** Document forms only — promotes the field into the top header grid
   *  alongside date, number and party, instead of hiding it in a tab. */
  header?: boolean;
  /** Document forms only — which tab the field sits under. Defaults to
   *  "additional". */
  tab?: DocumentFormTab;
}

export interface SectionConfig {
  label: string;
  fields: FieldConfig[];
  /** One-line purpose under the heading. */
  description?: string;
  /** Only on the "new" form, not when editing. */
  createOnly?: boolean;
  /** Shown (and submitted) only when the signed-in user holds all of these permissions. */
  permissions?: string[];
}

export interface ColumnConfig {
  /** Dot path into the record, e.g. "billingAddress.city". */
  key: string;
  label: string;
  /** Query-param name enabling the inline column filter input. */
  filterParam?: string;
  /** Field name sent as sortBy when the header is clicked. */
  sortField?: string;
  type?: "text" | "badge" | "money" | "number" | "date" | "count" | "label" | "reference" | "yesno";
  /** For type "label": stored value → display text, e.g. PERCENT → "Percent". */
  labels?: Record<string, string>;
  /** For type "reference": show the referenced record's label, not its id (a list of ids shows each label). */
  reference?: { resource: string; labelField: string };
}

/**
 * Describes a master's screens. Plain data only: server pages pass it to
 * client components, so a function anywhere in it breaks the screen.
 */
export interface ResourceUi {
  key: string;
  title: string;
  singular: string;
  apiPath: string;
  basePath: string;
  columns: ColumnConfig[];
  sections: SectionConfig[];
  /** Field used as the edit-page title; defaults to "name". */
  titleField?: string;
  /** New records start from these workspace settings: section + form field → setting key. */
  settingsDefaults?: { section: string; map: Record<string, string> };
  /** The form fills the salary heads live from the chosen salary structure and the amount (src/lib/hr/salaryForm.ts). */
  salarySplit?: boolean;
  /** Permission keys when they are not `<key>.create/edit/delete` (must match the server definition). */
  permissions?: { create: string; edit: string; delete: string };
  /** Key into PAYROLL_HELP (src/lib/hr/payrollHelp.ts): a "How this works" panel on the list and form. */
  help?: string;
  /**
   * Rows the system provides rather than the master (e.g. the built-in salary heads),
   * listed first with a "Built-in" badge and no select or delete. Keyed like the
   * columns; hidden while searching or filtering, and only on the first page.
   */
  fixedRows?: Record<string, unknown>[];
  /**
   * Where the fixed rows' current values come from (a GET answering `{ items }`, reloaded
   * with the list; `fixedRows` shows until it answers) and the screen that edits them,
   * offered as an Edit button to holders of `editPermission`.
   */
  fixedRowsSource?: { url: string; editHref: string; editPermission: string };
}
