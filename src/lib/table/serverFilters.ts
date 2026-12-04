import { Types } from "mongoose";
import { dayRange } from "@/lib/services/businessContext";

/**
 * The column filters of a paged list (`?f.<column>=…`, written by
 * useServerTableView in the syntax of filters.ts) as MongoDB conditions.
 * Only columns the list declares are read, so a caller can't filter on
 * anything else, and everything stays inside the list's own businessId.
 */
export type Condition = Record<string, unknown>;

export interface FilterField {
  /** Field path; defaults to the column key. */
  path?: string;
  type?: "text" | "number" | "money" | "date" | "datetime";
  /** For a column that shows another record's name: turns the text match into a condition on this list. */
  where?: (match: unknown) => Promise<Condition> | Condition;
}

const escapeRegex = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A text filter as a match: "=X" exactly, "=" blank, else contains. */
function textMatch(filter: string): unknown {
  if (filter === "=") return { $in: [null, ""] };
  return filter.startsWith("=") ? filter.slice(1).trim() : { $regex: escapeRegex(filter), $options: "i" };
}

function numberMatch(filter: string, money: boolean): unknown {
  const f = filter.replace(/[,\s₹]/g, "");
  const num = (v: string) => (money ? Types.Decimal128.fromString(v) : Number(v));
  const range = /^(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)$/.exec(f);
  if (range) return { $gte: num(range[1]), $lte: num(range[2]) };
  const cmp = /^(>=|<=|>|<|=)?(-?\d+(?:\.\d+)?)$/.exec(f);
  if (!cmp) return undefined;
  const op = { ">": "$gt", ">=": "$gte", "<": "$lt", "<=": "$lte", "=": "$eq" }[cmp[1] ?? "="]!;
  return { [op]: num(cmp[2]) };
}

export async function columnConditions(params: URLSearchParams | undefined, fields: Record<string, FilterField>): Promise<Condition[]> {
  const out: Condition[] = [];
  for (const [key, field] of Object.entries(fields)) {
    const filter = params?.get(`f.${key}`)?.trim().slice(0, 200);
    if (!filter) continue;
    let match: unknown;
    if (field.type === "date" || field.type === "datetime") {
      const [from, to = from] = filter.split("..");
      match = dayRange(DAY.test(from) ? from : undefined, DAY.test(to) ? to : undefined);
    } else if (field.type === "number" || field.type === "money") {
      match = numberMatch(filter, field.type === "money");
    } else {
      match = textMatch(filter);
    }
    if (match === undefined) continue;
    out.push(field.where ? await field.where(match) : { [field.path ?? key]: match });
  }
  return out;
}

/** Adds the column filters to a list's filter. */
export async function addColumnFilters(filter: Condition, params: URLSearchParams | undefined, fields: Record<string, FilterField>) {
  const conditions = await columnConditions(params, fields);
  if (conditions.length > 0) filter.$and = [...((filter.$and as Condition[] | undefined) ?? []), ...conditions];
}

/** `where` for a column showing the name of a referenced record: `refName(Warehouse, businessId, "warehouseId")`. */
export function refName(
  model: { distinct: (field: "_id", filter: Condition) => PromiseLike<unknown[]> },
  businessId: Types.ObjectId,
  path: string,
  nameFields: string[] = ["name"]
) {
  return async (match: unknown): Promise<Condition> => {
    const ids = await model.distinct("_id", { businessId, $or: nameFields.map((f) => ({ [f]: match })) });
    return { [path]: { $in: ids } };
  };
}
