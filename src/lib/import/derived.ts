import type { FieldConfig, ResourceUi } from "@/lib/resources/ui/types";
import type { ImportDefinition, ImportFieldDef } from "./types";

/**
 * Import columns for a master that has no hand-written definition in `IMPORTS`, read from its form:
 * one column per field the form edits, with the same label, required mark and choices. Pure (no
 * server code), so the list screen can tell a module is importable from the config it already has.
 *
 * Left out: pictures, rich text, inline tables (lines, variants), calculated fields, fields shown
 * only to some permissions and pickers that load from another endpoint or store a code. A blank cell
 * keeps the stored value on an update, so a record's lines or pictures are never wiped by a sheet.
 * When a required field is one of those, the sheet only updates saved records (`updateOnly`).
 */
export function importDefinitionFromUi(ui: ResourceUi | undefined): ImportDefinition | undefined {
  if (!ui) return undefined;
  const fields: ImportFieldDef[] = [];
  let missingRequired = false;
  const seen = new Set<string>();

  for (const section of ui.sections) {
    for (const f of section.fields) {
      if (seen.has(f.name)) continue;
      seen.add(f.name);
      const column = columnFor(f);
      if (column) fields.push(column);
      else if (f.required) missingRequired = true;
    }
  }
  if (fields.length === 0) return undefined;

  // A typed code that must be unique finds the saved record (as on the hand-written imports).
  const code = fields.find((f) => !f.lookup && f.type === "text" && /^(code|[a-z]+Code)$/.test(f.path) && f.path !== "hsnCode");
  return {
    resource: ui.key,
    title: ui.title,
    ...(code ? { duplicateKey: { path: code.path, header: code.header } } : {}),
    fullCheck: true,
    workspaceLists: fields.some((f) => f.lookup),
    derived: true,
    ...(missingRequired ? { updateOnly: true } : {}),
    fields,
  };
}

const TEXT_TYPES = new Set(["text", "textarea", "email", "tel"]);

function columnFor(f: FieldConfig): ImportFieldDef | null {
  if (f.compute || f.permissions || f.generate || f.image) return null;
  const base = { header: f.label, path: f.name, ...(f.required ? { required: true } : {}), ...(f.hint ? { hint: f.hint } : {}) };

  if (TEXT_TYPES.has(f.type)) return { ...base, type: "text", example: "" };
  if (f.type === "number") return { ...base, type: "number", example: "" };
  if (f.type === "money") return { ...base, type: "money", hint: f.hint ?? "Digits without commas", example: "" };
  if (f.type === "date") return { ...base, type: "date", hint: f.hint ?? "DD-MM-YYYY", example: "" };
  if (f.type === "checkbox") return { ...base, type: "boolean", options: ["Yes", "No"], example: "" };
  if (f.type === "select") {
    const options = (f.options ?? []).map((o) => o.value).filter((v) => v !== "");
    if (options.length === 0) return null;
    const labels = (f.options ?? []).filter((o) => o.value !== "" && o.label !== o.value).map((o) => `${o.value} = ${o.label}`);
    return { ...base, options, ...(labels.length > 0 ? { hint: [f.hint, labels.join(", ")].filter(Boolean).join(". ") } : {}), example: "" };
  }
  if ((f.type === "reference" || f.type === "multiReference") && f.reference && !f.reference.url && !f.reference.valueField) {
    const label = f.label.replace(/\s*\(.*\)$/, "");
    const multiple = f.type === "multiReference";
    return {
      ...base,
      hint: f.hint ?? `${multiple ? "Names" : "Name"} as saved in ${label}${multiple ? ", separated by commas" : ""} (must already exist)`,
      example: "",
      lookup: {
        resource: f.reference.resource,
        // The name the picker shows, or a code typed instead (masters that have one).
        matchField: [...new Set(["code", f.reference.labelField])],
        listField: f.reference.labelField,
        label,
        ...(multiple ? { multiple: true } : {}),
      },
    };
  }
  return null;
}
