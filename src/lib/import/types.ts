export interface ImportFieldDef {
  /** Column header used in the template and expected in the upload. */
  header: string;
  /** Path on the payload sent to the create API, e.g. "billingAddress.city". */
  path: string;
  required?: boolean;
  /** Free-text guidance written into the template's instructions sheet. */
  hint?: string;
  /** Example value for the sample row. */
  example?: string;
  /**
   * "text" keeps the column as text in the Excel template (phone, Aadhaar and account numbers
   * keep their leading zeros); "date" is shown DD-MM-YYYY in templates, takes dd-mm-yyyy / dd/mm/yyyy /
   * yyyy-mm-dd and sends yyyy-mm-dd.
   */
  type?: "text" | "number" | "money" | "boolean" | "date";
  /**
   * The only values the column takes (a drop-down in the Excel template). Matched ignoring case,
   * spaces and underscores ("full time" = FULL_TIME) and sent as written here.
   */
  options?: string[];
  /**
   * Resolve a human-readable value (e.g. a category *name*) to the id the API
   * expects. Declared per field so imports can reference masters by name
   * rather than forcing users to paste ObjectIds.
   */
  lookup?: {
    resource: string;
    /** Field (or fields, tried together, e.g. code and name) matched against the cell. */
    matchField: string | string[];
    label: string;
    /** The cell lists several, separated by commas; the path gets a list of ids. */
    multiple?: boolean;
    /** Which of the match fields the template's drop-down lists; the last one by default. */
    listField?: string;
  };
}

export interface ImportDefinition {
  /** Master resource key, e.g. "vendors". */
  resource: string;
  title: string;
  fields: ImportFieldDef[];
  /** Field used to detect rows that already exist. */
  duplicateKey?: { path: string; header: string };
  /** More fields that must be unique, e.g. a code typed in the file: a row whose value is taken is a duplicate too. */
  extraDuplicateKeys?: { path: string; header: string }[];
  /**
   * Also run the resource's own pre-save checks (`prepareWrite`, `validateCreate`) on every row in the
   * preview, so a row the form would refuse (salary that can't be split, punch card already used) is
   * flagged before anything is saved, not at commit.
   */
  fullCheck?: boolean;
  /**
   * The Excel template gets a "Lists" sheet with the workspace's own values for every lookup column
   * (drop-downs in the Data sheet), and the sample row uses the first of each.
   */
  workspaceLists?: boolean;
  /**
   * Values worked out on the server (after `fullCheck`), shown under each ready row in the preview,
   * e.g. the salary heads a gross amount splits into.
   */
  summaryFields?: { label: string; path: string }[];
  /** Read from the master's form (`importDefinitionFromUi`) rather than written in `IMPORTS`. */
  derived?: boolean;
  /** A required field can't be a column (a picture, inline lines): the sheet only updates saved records. */
  updateOnly?: boolean;
}

/**
 * The Update sheet's first column: the saved record each row is for. A row with it updates that record
 * (its name or code may change too); a row without it is a new record, or the record its key names.
 */
export const RECORD_ID_HEADER = "Record ID";

export interface ImportRowError {
  /** 1-based row number as it appears in the user's file (header = row 1). */
  row: number;
  column?: string;
  message: string;
}

export interface ImportPreviewRow {
  row: number;
  values: Record<string, unknown>;
  errors: ImportRowError[];
  /** True when an existing record already has this duplicate key: the row is for that record. */
  duplicate?: boolean;
  /** The existing record the row updates; `values` then holds only the filled-in fields. */
  existingId?: string;
  /** What the row changes on that record (empty: the record already reads like the row). */
  changes?: { column: string; from: string; to: string }[];
  /** Calculated values for the preview (see `summaryFields`). */
  summary?: string;
}

export interface ImportPreviewResult {
  resource: string;
  title: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  /** Rows for records that already exist (updated or unchanged). */
  duplicateRows: number;
  /** Rows that change an existing record (master imports; absent where rows can't update, e.g. attendance). */
  updateRows?: number;
  /** Rows for existing records that already read like the row. */
  unchangedRows?: number;
  rows: ImportPreviewRow[];
  errors: ImportRowError[];
  /** Headers the file actually contained, for a mismatch hint. */
  detectedHeaders: string[];
  missingHeaders: string[];
}

export interface ImportCommitResult {
  resource: string;
  imported: number;
  /** Existing records the file updated. */
  updated: number;
  skippedDuplicates: number;
}
