"use client";

import Select from "@/components/ui/Select";
import { IconPlus, IconTrash } from "@/components/icons";
import { NO_VALUE_OPERATORS, operatorLabel, operatorsFor, type Catalog, type CatalogField, type FilterGroup, type FilterRule } from "@/lib/hr/customReports/types";

/**
 * Step 5: conditions in groups. Inside a group the rules are joined with AND
 * (match all) or OR (match any); groups are joined with AND, so
 * "(Department is Sales OR Department is HR) AND Net salary > 20,000" is two
 * groups. Only fields of the chosen modules are offered, and each type gets
 * its own conditions and input.
 */
export default function FilterBuilder({
  catalog,
  fieldKeys,
  groups,
  onChange,
}: {
  catalog: Catalog;
  fieldKeys: string[];
  groups: FilterGroup[];
  onChange: (groups: FilterGroup[]) => void;
}) {
  const fields = fieldKeys.map((k) => catalog.fields[k]).filter(Boolean).sort((a, b) => a.label.localeCompare(b.label));
  const first = fields[0];
  const newRule = (): FilterRule => ({ field: first?.key ?? "", op: first ? operatorsFor(first.type, Boolean(first.options?.length))[0] : "eq", value: "", value2: "" });

  const setGroup = (i: number, g: FilterGroup) => onChange(groups.map((x, j) => (j === i ? g : x)));
  const setRule = (gi: number, ri: number, r: FilterRule) => setGroup(gi, { ...groups[gi], rules: groups[gi].rules.map((x, j) => (j === ri ? r : x)) });
  const removeRule = (gi: number, ri: number) => {
    const rules = groups[gi].rules.filter((_, j) => j !== ri);
    onChange(rules.length === 0 ? groups.filter((_, j) => j !== gi) : groups.map((x, j) => (j === gi ? { ...x, rules } : x)));
  };

  if (fields.length === 0) return <p className="crbEmptyNote">Choose modules first; their fields can then be filtered.</p>;

  return (
    <div className="crbFilters">
      {groups.length === 0 && <p className="crbEmptyNote">No filters: the report includes every record in the period. Add a condition to narrow it down.</p>}
      {groups.map((g, gi) => (
        <div key={gi} className="crbFilterGroupWrap">
          {gi > 0 && <div className="crbJoin">AND</div>}
          <section className="crbFilterGroup">
            <header className="crbFilterGroupHead">
              <span>Match</span>
              <div className="crbSegment" role="radiogroup" aria-label="How the conditions combine">
                <button type="button" role="radio" aria-checked={g.match === "ALL"} className={g.match === "ALL" ? "crbSegOn" : undefined} onClick={() => setGroup(gi, { ...g, match: "ALL" })}>
                  All (AND)
                </button>
                <button type="button" role="radio" aria-checked={g.match === "ANY"} className={g.match === "ANY" ? "crbSegOn" : undefined} onClick={() => setGroup(gi, { ...g, match: "ANY" })}>
                  Any (OR)
                </button>
              </div>
              <span className="crbMuted">of these conditions</span>
              <button type="button" className="button buttonGhost buttonSm crbPushRight" onClick={() => onChange(groups.filter((_, j) => j !== gi))}>
                Remove group
              </button>
            </header>
            {g.rules.map((r, ri) => (
              <RuleRow key={ri} catalog={catalog} fields={fields} rule={r} join={ri > 0 ? (g.match === "ANY" ? "OR" : "AND") : null} onChange={(nr) => setRule(gi, ri, nr)} onRemove={() => removeRule(gi, ri)} />
            ))}
            <button type="button" className="button buttonSecondary buttonSm" onClick={() => setGroup(gi, { ...g, rules: [...g.rules, newRule()] })}>
              <IconPlus /> Add condition
            </button>
          </section>
        </div>
      ))}
      <button type="button" className="button buttonSecondary" onClick={() => onChange([...groups, { match: "ALL", rules: [newRule()] }])}>
        <IconPlus /> {groups.length === 0 ? "Add filter" : "Add condition group"}
      </button>
    </div>
  );
}

function RuleRow({ catalog, fields, rule, join, onChange, onRemove }: { catalog: Catalog; fields: CatalogField[]; rule: FilterRule; join: string | null; onChange: (r: FilterRule) => void; onRemove: () => void }) {
  const f = catalog.fields[rule.field];
  const ops = f ? operatorsFor(f.type, Boolean(f.options?.length)) : [];
  const needsValue = !NO_VALUE_OPERATORS.has(rule.op);

  const input = (value: string, set: (v: string) => void, label: string) => {
    if (!f) return null;
    if (f.type === "boolean")
      return (
        <Select className="select" value={value} onChange={(e) => set(e.target.value)} aria-label={label}>
          <option value="">Choose…</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </Select>
      );
    if (f.options?.length && (rule.op === "eq" || rule.op === "neq"))
      return (
        <Select className="select" value={value} onChange={(e) => set(e.target.value)} aria-label={label}>
          <option value="">Choose…</option>
          {f.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Select>
      );
    const type = f.type === "date" ? "date" : f.type === "month" ? "month" : f.type === "time" ? "time" : f.type === "number" || f.type === "money" ? "number" : "text";
    return <input className="input" type={type} step={type === "number" ? "any" : undefined} value={value} onChange={(e) => set(e.target.value)} aria-label={label} placeholder={type === "text" ? "Value" : undefined} />;
  };

  return (
    <div className="crbRule">
      <span className="crbRuleJoin">{join ?? "Where"}</span>
      <Select
        className="select crbRuleField"
        value={rule.field}
        onChange={(e) => {
          const nf = catalog.fields[e.target.value];
          const nops = nf ? operatorsFor(nf.type, Boolean(nf.options?.length)) : [];
          onChange({ field: e.target.value, op: nops.includes(rule.op) ? rule.op : nops[0] ?? "eq", value: "", value2: "" });
        }}
        aria-label="Field"
      >
        {fields.map((x) => (
          <option key={x.key} value={x.key}>
            {x.label}
          </option>
        ))}
      </Select>
      <Select className="select crbRuleOp" value={rule.op} onChange={(e) => onChange({ ...rule, op: e.target.value as FilterRule["op"] })} aria-label="Condition">
        {ops.map((o) => (
          <option key={o} value={o}>
            {operatorLabel(o, f?.type ?? "text")}
          </option>
        ))}
      </Select>
      <div className="crbRuleValue">
        {needsValue && input(rule.value, (v) => onChange({ ...rule, value: v }), "Value")}
        {needsValue && rule.op === "between" && (
          <>
            <span className="crbMuted">and</span>
            {input(rule.value2, (v) => onChange({ ...rule, value2: v }), "Second value")}
          </>
        )}
      </div>
      <button type="button" className="iconButton" aria-label="Remove condition" onClick={onRemove}>
        <IconTrash />
      </button>
    </div>
  );
}
