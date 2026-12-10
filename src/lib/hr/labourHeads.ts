import Decimal from "decimal.js";
import { Types } from "mongoose";
import { SalaryStructure } from "@/models/hr";
import { Contractor } from "@/models/contractLabour";
import { COMPONENT_FIELD, isBuiltInHead, splitSalary, type StructureLine } from "./salaryStructureMath";
import { loadBuiltInHeads } from "./payrollSettings";
import { headNames, loadSalaryHeads } from "./salaryHeads";
import type { AnyDoc } from "./common";

/*
 * A contractor's salary structure on the labour wage sheet: each worker's day
 * wages (not overtime or incentive) are split into the structure's heads, in
 * its line order, the same maths as an employee's gross (splitSalary). The
 * heads always add up to the wages, so pay, totals and vouchers don't change.
 */

export interface LabourStructure {
  id: string;
  code: string;
  name: string;
  updatedAt: Date | null;
  lines: StructureLine[];
  roundingDecimals: number;
  /** Head code → name on the wage sheet (built-in names as edited under Salary Heads). */
  names: Map<string, string>;
}

export interface WageHead {
  code: string;
  name: string;
  amount: Decimal;
}

/** The live structures with these ids, ready to split wages. */
export async function loadLabourStructures(businessId: Types.ObjectId, ids: unknown[]): Promise<Map<string, LabourStructure>> {
  const wanted = [...new Set(ids.filter(Boolean).map(String))].filter((id) => Types.ObjectId.isValid(id));
  if (wanted.length === 0) return new Map();
  const [docs, builtIn, added] = await Promise.all([
    SalaryStructure.find({ businessId, _id: { $in: wanted }, deletedAt: null }).lean<AnyDoc[]>(),
    loadBuiltInHeads(businessId),
    loadSalaryHeads(businessId),
  ]);
  const names = headNames(added);
  for (const [code, rule] of Object.entries(builtIn)) names.set(code, rule.label);
  return new Map(
    docs.map((s) => [
      String(s._id),
      {
        id: String(s._id),
        code: (s.code ?? "") as string,
        name: (s.name ?? "") as string,
        updatedAt: (s.updatedAt as Date) ?? null,
        lines: ((s.lines ?? []) as StructureLine[]).map((l) => ({ component: l.component, calcType: l.calcType, value: Number(l.value ?? 0) })),
        roundingDecimals: Number(s.roundingDecimals ?? 0),
        names,
      },
    ])
  );
}

/**
 * Splits a worker's wages by the structure, one head per line in line order.
 * Throws (with the reason) when the fixed and percentage heads come to more
 * than the wages, e.g. a worker paid for only a few days.
 */
export function splitLabourWages(s: LabourStructure, wages: Decimal.Value): WageHead[] {
  const total = new Decimal(wages || 0);
  const heads = [...new Set(s.lines.map((l) => l.component))];
  const name = (code: string) => s.names.get(code) || code;
  if (total.lte(0)) return heads.map((code) => ({ code, name: name(code), amount: new Decimal(0) }));
  const split = splitSalary(s.lines, total, s.roundingDecimals);
  const extra = new Map(split.extraHeads.map((h) => [h.code, new Decimal(h.amount)]));
  return heads.map((code) => ({ code, name: name(code), amount: isBuiltInHead(code) ? new Decimal(split[COMPONENT_FIELD[code]]) : extra.get(code) ?? new Decimal(0) }));
}

/** Identifies a structure as it stood: a draft split by an older version (or another structure) is out of date. "" = none. */
export const structureKey = (id: unknown, updatedAt: unknown) => (id ? `${String(id)}:${updatedAt ? new Date(updatedAt as Date).getTime() : ""}` : "");

/** The structure key each contractor's wages would be split by now. */
export async function currentStructureKeys(businessId: Types.ObjectId, contractorIds: unknown[]): Promise<Map<string, string>> {
  const ids = [...new Set(contractorIds.map(String))];
  if (ids.length === 0) return new Map();
  const contractors = await Contractor.find({ businessId, _id: { $in: ids } }, { salaryStructureId: 1 }).lean<AnyDoc[]>();
  const structures = await SalaryStructure.find(
    { businessId, _id: { $in: contractors.map((c) => c.salaryStructureId).filter(Boolean) }, deletedAt: null },
    { updatedAt: 1 }
  ).lean<AnyDoc[]>();
  const live = new Map(structures.map((s) => [String(s._id), s]));
  return new Map(
    contractors.map((c) => {
      const s = c.salaryStructureId ? live.get(String(c.salaryStructureId)) : undefined;
      return [String(c._id), s ? structureKey(s._id, s.updatedAt) : ""];
    })
  );
}

/** The key a run's wages were split by. */
export const runStructureKey = (run: AnyDoc) => structureKey(run.salaryStructureId, run.salaryStructure?.updatedAt);
