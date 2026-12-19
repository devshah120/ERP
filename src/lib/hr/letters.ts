import mongoose, { Types } from "mongoose";
import Decimal from "decimal.js";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { detectFileType } from "@/lib/storage/service";
import { hasPermission, type AuthContext } from "@/lib/auth/context";
import { amountInWords } from "@/lib/documents/numberToWords";
import { formatMoney } from "@/lib/format/number";
import { Business } from "@/models/Business";
import { Branch } from "@/models/Branch";
import { User } from "@/models/User";
import { MasterCounter } from "@/models/MasterCounter";
import {
  Employee,
  HrDepartment,
  Designation,
  HrGrade,
  EmploymentChange,
  SalaryHead,
  WORKING_STATUSES,
  EMPLOYMENT_TYPES,
  HISTORY_MONEY_FIELDS,
} from "@/models/hr";
import { LetterTemplate, LetterTemplateImage, IssuedLetter } from "@/models/letters";
import { createHash } from "node:crypto";
import { holdForApproval } from "@/lib/approvals/service";
import { COMPONENT_LABELS, COMPONENT_FIELD, BUILT_IN_HEADS, normalizeExtraHeads, structureGross, headAmount } from "./salaryStructureMath";
import { toDay } from "./calendar";
import { escapeRegex, objectId, type AnyDoc } from "./common";
import { fillLetter, escapeHtml } from "./letterHtml";
import { LETTER_TYPES, LETTER_TYPE_RULES, LETTER_IMAGE_SLOTS, LETTER_IMAGE_FIELD, LETTER_IMAGE_LABELS, type LetterImageSlot, type LetterType } from "./letterFields";

/*
 * HR letters. A template (master hr-letter-templates) is HTML with {{Field}}
 * placeholders and up to four images. Letter Generation picks employees by
 * the template's kind of letter and the filters, previews one, and issues
 * letters: each gets a number from one series (LTR-000001…) and keeps its
 * filled-in body, so a reprint never changes. Issued letters can be
 * cancelled, never edited.
 */

export const MAX_LETTER_IMAGE_BYTES = 2 * 1024 * 1024;
const LEAVING_STATUSES = ["ON_NOTICE", "RESIGNED", "TERMINATED", "RETIRED"];
const LETTER_SERIES = "HR_LETTER";
const LETTER_PREFIX = "LTR";

const idOrBlank = z.string().trim().regex(/^([a-f\d]{24})?$/i, "Choose a valid record").optional();
const dateOrBlank = z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Use a date like 2026-04-01").optional();

const filterFields = {
  templateId: objectId,
  query: z.string().trim().max(100).optional(),
  employeeId: idOrBlank,
  fromDate: dateOrBlank,
  toDate: dateOrBlank,
  branchId: idOrBlank,
  departmentId: idOrBlank,
  designationId: idOrBlank,
  gradeId: idOrBlank,
  employmentType: z.enum(["", ...EMPLOYMENT_TYPES]).optional(),
};

export const letterCandidatesSchema = z
  .object({
    ...filterFields,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(500).default(50),
  })
  .refine((v) => !v.fromDate || !v.toDate || v.fromDate <= v.toDate, { path: ["toDate"], message: "To date is before the from date" });

export const letterPreviewSchema = z.object({
  templateId: objectId,
  employeeId: objectId,
  letterDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the letter date"),
  fromDate: dateOrBlank,
  toDate: dateOrBlank,
});

export const issueLettersSchema = z.object({
  templateId: objectId,
  employeeIds: z.array(objectId).min(1, "Choose at least one employee").max(500, "Issue at most 500 letters at a time"),
  letterDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the letter date"),
  fromDate: dateOrBlank,
  toDate: dateOrBlank,
});

export const issuedListSchema = z.object({
  query: z.string().trim().max(100).optional(),
  templateId: idOrBlank,
  letterType: z.enum(["", ...LETTER_TYPES]).optional(),
  employeeId: idOrBlank,
  status: z.enum(["", "ISSUED", "CANCELLED"]).optional(),
  fromDate: dateOrBlank,
  toDate: dateOrBlank,
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});

export const cancelLetterSchema = z.object({ reason: z.string().trim().min(3, "Say why the letter is cancelled").max(300) });

/* ------------------------------------------------------------------ */
/* Template images                                                     */
/* ------------------------------------------------------------------ */

export function isLetterImageSlot(v: string): v is LetterImageSlot {
  return (LETTER_IMAGE_SLOTS as readonly string[]).includes(v);
}

const imageUrl = (templateId: unknown, slot: LetterImageSlot, at: unknown) =>
  at ? `/api/hr/letter-templates/${String(templateId)}/images/${slot}?v=${new Date(at as Date).getTime()}` : null;

async function findTemplate(businessId: Types.ObjectId, id: string, opts: { live?: boolean } = {}): Promise<AnyDoc> {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Letter template not found");
  const filter: Record<string, unknown> = { _id: id, businessId };
  if (opts.live !== false) filter.deletedAt = null;
  const t = await LetterTemplate.findOne(filter).lean<AnyDoc>();
  if (!t) throw AppError.notFound("Letter template not found");
  return t;
}

/** Editing a template's images needs edit rights, or create rights on a template the caller just added. */
function assertCanSetImages(ctx: AuthContext, t: AnyDoc) {
  if (hasPermission(ctx, "hr-letter-templates.edit")) return;
  if (hasPermission(ctx, "hr-letter-templates.create") && String(t.createdBy ?? "") === String(ctx.userId)) return;
  throw AppError.forbidden("Changing a template's images needs permission to edit letter templates (hr-letter-templates.edit).");
}

export async function saveTemplateImage(ctx: AuthContext, templateId: string, slot: LetterImageSlot, file: unknown) {
  const t = await findTemplate(ctx.businessId, templateId);
  assertCanSetImages(ctx, t);
  if (!(file instanceof File) || file.size === 0) throw AppError.badRequest("Choose an image to upload", "NO_FILE");
  if (file.size > MAX_LETTER_IMAGE_BYTES) throw AppError.badRequest("The image is larger than 2 MB", "FILE_TOO_LARGE");
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = detectFileType(bytes);
  if (!type || !type.mime.startsWith("image/")) throw AppError.badRequest("Only JPG and PNG images can be uploaded", "UNSUPPORTED_FILE");

  const now = new Date();
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await LetterTemplateImage.updateOne(
        { businessId: ctx.businessId, templateId: t._id, slot },
        { $set: { mimeType: type.mime, size: bytes.length, data: bytes, updatedBy: ctx.userId } },
        { upsert: true, session }
      );
      await LetterTemplate.updateOne({ _id: t._id, businessId: ctx.businessId }, { [LETTER_IMAGE_FIELD[slot]]: now, updatedBy: ctx.userId }, { session });
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.letter-templates", documentType: "LetterTemplate", documentId: t._id, newValue: { [slot]: `${type.ext}, ${bytes.length} bytes` }, reason: `${LETTER_IMAGE_LABELS[slot]} changed` });
  return { url: imageUrl(t._id, slot, now) };
}

export async function removeTemplateImage(ctx: AuthContext, templateId: string, slot: LetterImageSlot) {
  const t = await findTemplate(ctx.businessId, templateId);
  assertCanSetImages(ctx, t);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await LetterTemplateImage.deleteOne({ businessId: ctx.businessId, templateId: t._id, slot }, { session });
      await LetterTemplate.updateOne({ _id: t._id, businessId: ctx.businessId }, { [LETTER_IMAGE_FIELD[slot]]: null, updatedBy: ctx.userId }, { session });
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "UPDATE", module: "hr.letter-templates", documentType: "LetterTemplate", documentId: t._id, reason: `${LETTER_IMAGE_LABELS[slot]} removed` });
  return { url: null };
}

/** The image bytes; a deleted template's images still serve, so its issued letters reprint. */
export async function readTemplateImage(ctx: AuthContext, templateId: string, slot: LetterImageSlot) {
  if (!Types.ObjectId.isValid(templateId)) throw AppError.notFound("Image not found");
  const doc = await LetterTemplateImage.findOne({ businessId: ctx.businessId, templateId, slot }).select("+data").lean<AnyDoc>();
  if (!doc) throw AppError.notFound("Image not found");
  const raw = doc.data as Buffer | { buffer: Buffer };
  return { data: Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer), mimeType: doc.mimeType as string };
}

/* ------------------------------------------------------------------ */
/* Choosing employees                                                  */
/* ------------------------------------------------------------------ */

const day = (v: string) => toDay(v);

/** Job or salary changes that count as this kind of letter's change. */
function revisionMatch(type: LetterType): Record<string, unknown> {
  const salary = { $or: [{ changeType: "SALARY_REVISION" }, { changedFields: { $in: [...HISTORY_MONEY_FIELDS, "extraHeads"] } }] };
  const kinds: Partial<Record<LetterType, Record<string, unknown>>> = {
    PROMOTION: { $or: [{ changeType: "PROMOTION" }, { changedFields: "designationId" }] },
    TRANSFER: { $or: [{ changeType: "TRANSFER" }, { changedFields: { $in: ["branchId", "workLocation", "departmentId"] } }] },
  };
  return { source: { $ne: "BASELINE" }, ...(kinds[type] ?? salary) };
}

const BASIS_FIELD = { JOINING: "dateOfJoining", CONFIRMATION: "confirmationDate", PROBATION_END: "probationEndDate", EXIT: "dateOfExit" } as const;

/** Mongo filter for the employees a template's letter may go to, with the screen's filters. */
async function candidateFilter(ctx: AuthContext, template: AnyDoc, p: Partial<z.infer<typeof letterCandidatesSchema>>) {
  const rule = LETTER_TYPE_RULES[template.letterType as LetterType] ?? LETTER_TYPE_RULES.OTHER;
  const filter: Record<string, unknown> = { businessId: ctx.businessId, deletedAt: null };
  const and: Record<string, unknown>[] = [];
  if (rule.people === "WORKING") filter.employmentStatus = { $in: [...WORKING_STATUSES] };
  else and.push({ $or: [{ employmentStatus: { $in: LEAVING_STATUSES } }, { dateOfExit: { $ne: null } }] });
  // A user limited to some branches only reaches those branches' people.
  if (!ctx.permissions.includes("*") && ctx.branchIds.length > 0) filter.branchId = { $in: ctx.branchIds };
  if (p.employeeId) filter._id = new Types.ObjectId(p.employeeId);
  if (p.branchId) and.push({ branchId: new Types.ObjectId(p.branchId) });
  if (p.departmentId) filter.departmentId = new Types.ObjectId(p.departmentId);
  if (p.designationId) filter.designationId = new Types.ObjectId(p.designationId);
  if (p.gradeId) filter.gradeId = new Types.ObjectId(p.gradeId);
  if (p.employmentType) filter.employmentType = p.employmentType;
  if (p.query) {
    const rx = { $regex: escapeRegex(p.query), $options: "i" };
    and.push({ $or: [{ name: rx }, { employeeCode: rx }] });
  }
  const range: Record<string, Date> = {};
  if (p.fromDate) range.$gte = day(p.fromDate);
  if (p.toDate) range.$lte = day(p.toDate);
  if (Object.keys(range).length > 0) {
    if (rule.date === "REVISION") {
      const ids = await EmploymentChange.distinct("employeeId", { businessId: ctx.businessId, effectiveDate: range, ...revisionMatch(template.letterType) });
      and.push({ _id: { $in: ids } });
    } else {
      and.push({ [BASIS_FIELD[rule.date]]: range });
    }
  }
  if (and.length > 0) filter.$and = and;
  return { filter, rule };
}

async function namesById(model: mongoose.Model<AnyDoc>, businessId: Types.ObjectId, ids: unknown[]): Promise<Map<string, AnyDoc>> {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (unique.length === 0) return new Map();
  const rows = await model.find({ businessId, _id: { $in: unique } }).lean<AnyDoc[]>();
  return new Map(rows.map((r) => [String(r._id), r]));
}

/** The employees a template's letter can go to, with the date the filter reads and the letters they already have from it. */
export async function letterCandidates(ctx: AuthContext, params: z.infer<typeof letterCandidatesSchema>) {
  const template = await findTemplate(ctx.businessId, params.templateId);
  const { filter, rule } = await candidateFilter(ctx, template, params);
  const [rows, total] = await Promise.all([
    Employee.find(filter, { employeeCode: 1, name: 1, departmentId: 1, designationId: 1, branchId: 1, workLocation: 1, dateOfJoining: 1, confirmationDate: 1, probationEndDate: 1, dateOfExit: 1, employmentStatus: 1 })
      .sort({ name: 1 })
      .skip((params.page - 1) * params.pageSize)
      .limit(params.pageSize)
      .lean<AnyDoc[]>(),
    Employee.countDocuments(filter),
  ]);
  const ids = rows.map((r) => r._id);
  const [depts, desigs, branches, issued, changes] = await Promise.all([
    namesById(HrDepartment, ctx.businessId, rows.map((r) => r.departmentId)),
    namesById(Designation, ctx.businessId, rows.map((r) => r.designationId)),
    namesById(Branch, ctx.businessId, rows.map((r) => r.branchId)),
    IssuedLetter.aggregate([
      { $match: { businessId: ctx.businessId, templateId: template._id, employeeId: { $in: ids }, status: "ISSUED" } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: "$employeeId", count: { $sum: 1 }, letterNo: { $first: "$letterNo" }, letterDate: { $first: "$letterDate" } } },
    ]),
    rule.date === "REVISION"
      ? EmploymentChange.find({ businessId: ctx.businessId, employeeId: { $in: ids }, ...revisionMatch(template.letterType) }, { employeeId: 1, effectiveDate: 1 }).sort({ effectiveDate: 1 }).lean<AnyDoc[]>()
      : Promise.resolve([] as AnyDoc[]),
  ]);
  const issuedBy = new Map((issued as AnyDoc[]).map((i) => [String(i._id), i]));
  const from = params.fromDate ? day(params.fromDate) : null;
  const to = params.toDate ? day(params.toDate) : null;
  const lastChange = new Map<string, Date>();
  for (const c of changes) {
    const at = toDay(c.effectiveDate);
    if ((from && at < from) || (to && at > to)) continue;
    lastChange.set(String(c.employeeId), at);
  }

  return {
    template: { id: String(template._id), code: template.code, name: template.name, letterType: template.letterType, dateBasis: rule.date, people: rule.people },
    items: rows.map((e) => {
      const prior = issuedBy.get(String(e._id));
      const basisDate = rule.date === "REVISION" ? lastChange.get(String(e._id)) ?? null : e[BASIS_FIELD[rule.date]] ?? null;
      return {
        id: String(e._id),
        code: e.employeeCode as string,
        name: e.name as string,
        department: depts.get(String(e.departmentId))?.name ?? "",
        designation: desigs.get(String(e.designationId))?.name ?? "",
        location: branches.get(String(e.branchId))?.name ?? e.workLocation ?? "",
        employmentStatus: e.employmentStatus as string,
        basisDate,
        issued: prior ? { count: prior.count as number, letterNo: prior.letterNo as string, letterDate: prior.letterDate as Date } : null,
      };
    }),
    total,
  };
}

/* ------------------------------------------------------------------ */
/* Filling a letter                                                    */
/* ------------------------------------------------------------------ */

const DATE_FMT = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const fmtDate = (v: unknown) => (v ? DATE_FMT.format(toDay(v as Date)) : "");
const fmtMoney = (d: Decimal) => formatMoney(d.toFixed(2));
const GENDER_LABEL: Record<string, string> = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };
const INITIAL: Record<string, string> = { MALE: "Mr.", FEMALE: "Ms." };
const TYPE_LABEL: Record<string, string> = { FULL_TIME: "Full time", PART_TIME: "Part time", CONTRACT: "Contract", INTERN: "Intern", CONSULTANT: "Consultant" };
const STATUS_LABEL: Record<string, string> = { PROBATION: "On probation", CONFIRMED: "Confirmed", ON_NOTICE: "Serving notice", RESIGNED: "Resigned", TERMINATED: "Terminated", RETIRED: "Retired" };

/** Whole months between two days, e.g. joining → probation end. */
function monthsBetween(a: Date, b: Date): number {
  let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) months -= 1;
  return Math.max(0, months);
}

function periodText(months: number): string {
  const y = Math.floor(months / 12);
  const m = months % 12;
  const parts = [y > 0 ? `${y} year${y === 1 ? "" : "s"}` : "", m > 0 ? `${m} month${m === 1 ? "" : "s"}` : ""].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "less than a month";
}

const sortByDate = (rows: AnyDoc[]) =>
  [...rows].sort((a, b) => toDay(a.effectiveDate).getTime() - toDay(b.effectiveDate).getTime() || new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime());

/** Everything one batch of letters needs besides the employees: company, names, changes. */
async function letterContext(businessId: Types.ObjectId, template: AnyDoc, emps: AnyDoc[]) {
  const ids = emps.map((e) => e._id);
  const [business, changes, salaryHeads] = await Promise.all([
    Business.findById(businessId, { legalName: 1, tradeName: 1, address: 1, city: 1, state: 1, logoUrl: 1 }).lean<AnyDoc>(),
    EmploymentChange.find({ businessId, employeeId: { $in: ids } }).lean<AnyDoc[]>(),
    SalaryHead.find({ businessId, deletedAt: null }, { code: 1, name: 1 }).lean<AnyDoc[]>(),
  ]);
  const refs = (field: string) => [...emps.map((e) => e[field]), ...changes.map((c) => c.values?.[field])];
  const [depts, desigs, grades, branches, managers] = await Promise.all([
    namesById(HrDepartment, businessId, refs("departmentId")),
    namesById(Designation, businessId, refs("designationId")),
    namesById(HrGrade, businessId, emps.map((e) => e.gradeId)),
    namesById(Branch, businessId, refs("branchId")),
    namesById(Employee, businessId, emps.map((e) => e.reportingManagerId)),
  ]);
  const changesBy = new Map<string, AnyDoc[]>();
  for (const c of changes) changesBy.set(String(c.employeeId), [...(changesBy.get(String(c.employeeId)) ?? []), c]);
  for (const [k, list] of changesBy) changesBy.set(k, sortByDate(list));
  const revisionIds = new Set(
    (await EmploymentChange.distinct("_id", { businessId, employeeId: { $in: ids }, ...revisionMatch(template.letterType) })).map(String)
  );
  return { business: business ?? {}, depts, desigs, grades, branches, managers, changesBy, revisionIds, headNames: new Map(salaryHeads.map((h) => [h.code as string, h.name as string])) };
}

type LetterContext = Awaited<ReturnType<typeof letterContext>>;

function salaryTable(salary: AnyDoc, headNames: Map<string, string>): string {
  const rows: [string, Decimal][] = [];
  for (const code of BUILT_IN_HEADS) {
    const amount = headAmount(salary?.[COMPONENT_FIELD[code]]);
    if (!amount.isZero()) rows.push([COMPONENT_LABELS[code], amount]);
  }
  for (const h of normalizeExtraHeads(salary?.extraHeads)) if (!h.amount.isZero()) rows.push([headNames.get(h.code) ?? h.code, h.amount]);
  const gross = structureGross(salary ?? {});
  const cell = "border: 1px solid #555; padding: 4px 10px";
  const num = `${cell}; text-align: right`;
  const line = (label: string, amount: Decimal, bold = false) =>
    `<tr${bold ? ' style="font-weight: 700"' : ""}><td style="${cell}">${escapeHtml(label)}</td><td style="${num}">${fmtMoney(amount)}</td><td style="${num}">${fmtMoney(amount.times(12))}</td></tr>`;
  return (
    `<table style="border-collapse: collapse; width: 100%; margin: 8px 0">` +
    `<thead><tr><th style="${cell}; text-align: left">Component</th><th style="${num}">Monthly (₹)</th><th style="${num}">Annual (₹)</th></tr></thead>` +
    `<tbody>${rows.map(([l, a]) => line(l, a)).join("")}${line("Gross salary", gross, true)}</tbody></table>`
  );
}

const img = (src: string | null | undefined, style: string) => (src ? `<img src="${escapeHtml(src)}" alt="" style="${style}">` : "");

/** The {{Field}} values for one employee. */
function letterValues(template: AnyDoc, emp: AnyDoc, lc: LetterContext, letter: { letterNo: string; letterDate: Date; from: Date | null; to: Date | null }) {
  const b = lc.business;
  const rule = LETTER_TYPE_RULES[template.letterType as LetterType] ?? LETTER_TYPE_RULES.OTHER;
  const name = (m: Map<string, AnyDoc>, id: unknown) => (id ? (m.get(String(id))?.name as string) ?? "" : "");
  const branch = emp.branchId ? lc.branches.get(String(emp.branchId)) : null;

  // The change this letter is about: the latest of its kind up to the letter (or the range's end), and the state just before it.
  const history = lc.changesBy.get(String(emp._id)) ?? [];
  const until = rule.date === "REVISION" && letter.to ? letter.to : letter.letterDate;
  let target: AnyDoc = null;
  for (const c of history) {
    const at = toDay(c.effectiveDate);
    if (!lc.revisionIds.has(String(c._id)) || at > until) continue;
    if (rule.date === "REVISION" && letter.from && at < letter.from) continue;
    target = c;
  }
  const before = target ? history[history.indexOf(target) - 1] ?? null : null;
  // An increment / promotion / transfer letter states the salary after the change; any other letter the salary today.
  const salary = rule.date === "REVISION" && target ? target.values : emp;
  const gross = structureGross(salary ?? {});
  const prevGross = before ? structureGross(before.values) : null;
  const revised = target ? structureGross(target.values) : null;
  const increment = prevGross && revised ? revised.minus(prevGross) : null;

  const joined = emp.dateOfJoining ? toDay(emp.dateOfJoining) : null;
  const served = joined ? monthsBetween(joined, emp.dateOfExit ? toDay(emp.dateOfExit) : letter.letterDate) : null;
  const firstName = String(emp.name ?? "").trim().split(/\s+/)[0] ?? "";
  const address = [b.address, b.city, b.state].map((s: unknown) => String(s ?? "").trim()).filter(Boolean).join(", ");
  const imageAt = (slot: LetterImageSlot) => imageUrl(template._id, slot, template[LETTER_IMAGE_FIELD[slot]]);

  const text: Record<string, string> = {
    CompanyName: b.legalName ?? "",
    BranchName: (branch?.name as string) || b.tradeName || b.legalName || "",
    CompanyAddress: (branch?.address as string) || address,
    EmployeeCode: emp.employeeCode ?? "",
    EmployeeName: emp.name ?? "",
    Initial: INITIAL[emp.gender] ?? "",
    FirstName: firstName,
    FatherOrSpouseName: emp.fatherOrSpouseName ?? "",
    Gender: GENDER_LABEL[emp.gender] ?? "",
    Location: (branch?.name as string) || emp.workLocation || "",
    Department: name(lc.depts, emp.departmentId),
    Designation: name(lc.desigs, emp.designationId),
    Grade: name(lc.grades, emp.gradeId),
    EmployeeType: TYPE_LABEL[emp.employmentType] ?? "",
    EmploymentStatus: STATUS_LABEL[emp.employmentStatus] ?? "",
    ReportingManager: name(lc.managers, emp.reportingManagerId),
    JoiningDate: fmtDate(emp.dateOfJoining),
    BirthDate: fmtDate(emp.dateOfBirth),
    ProbationPeriod: joined && emp.probationEndDate ? periodText(monthsBetween(joined, toDay(emp.probationEndDate))) : "",
    ProbationEndDate: fmtDate(emp.probationEndDate),
    ConfirmationDate: fmtDate(emp.confirmationDate),
    ExitDate: fmtDate(emp.dateOfExit),
    ExitReason: emp.exitReason ?? "",
    ServicePeriod: served === null ? "" : periodText(served),
    CurrentAddress: emp.currentAddress ?? "",
    PermanentAddress: emp.permanentAddress ?? "",
    Phone: emp.phone ?? "",
    WorkEmail: emp.workEmail ?? "",
    PersonalEmail: emp.personalEmail ?? "",
    PanNumber: emp.panNumber ?? "",
    UanNumber: emp.uanNumber ?? "",
    PfNumber: emp.pfNumber ?? "",
    EsiNumber: emp.esiNumber ?? "",
    BankName: emp.bankName ?? "",
    BankAccountNumber: emp.bankAccountNumber ?? "",
    IfscCode: emp.ifscCode ?? "",
    Basic: fmtMoney(headAmount(salary?.basic)),
    Hra: fmtMoney(headAmount(salary?.hra)),
    Conveyance: fmtMoney(headAmount(salary?.conveyance)),
    SpecialAllowance: fmtMoney(headAmount(salary?.specialAllowance)),
    OtherAllowance: fmtMoney(headAmount(salary?.otherAllowance)),
    MonthlyGross: fmtMoney(gross),
    AnnualGross: fmtMoney(gross.times(12)),
    MonthlyGrossInWords: amountInWords(gross.toFixed(2)),
    AnnualGrossInWords: amountInWords(gross.times(12).toFixed(2)),
    RevisionDate: target ? fmtDate(target.effectiveDate) : "",
    PreviousGross: prevGross ? fmtMoney(prevGross) : "",
    RevisedGross: revised ? fmtMoney(revised) : "",
    IncrementAmount: increment ? fmtMoney(increment) : "",
    IncrementPercent: increment && prevGross && !prevGross.isZero() ? `${increment.div(prevGross).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toString()}%` : "",
    PreviousDesignation: before ? name(lc.desigs, before.values?.designationId) : "",
    PreviousDepartment: before ? name(lc.depts, before.values?.departmentId) : "",
    PreviousLocation: before ? name(lc.branches, before.values?.branchId) || before.values?.workLocation || "" : "",
    LetterNo: letter.letterNo,
    LetterDate: fmtDate(letter.letterDate),
    Today: fmtDate(new Date()),
  };
  const html: Record<string, string> = {
    CompanyLogo: img(b.logoUrl, "max-height: 80px; max-width: 240px"),
    CompanyLogo75: img(b.logoUrl, "max-height: 60px; max-width: 180px"),
    CompanyLogo50: img(b.logoUrl, "max-height: 40px; max-width: 120px"),
    SignatureImage: img(imageAt("signature"), "max-height: 70px; max-width: 220px"),
    StampImage: img(imageAt("stamp"), "max-height: 110px; max-width: 160px"),
    SalaryTable: salaryTable(salary, lc.headNames),
  };
  return { text, html };
}

/** Header and footer of a template's letters, as image URLs. */
function frame(template: AnyDoc) {
  return {
    headerUrl: imageUrl(template._id, "header", template.headerImageAt),
    footerUrl: imageUrl(template._id, "footer", template.footerImageAt),
  };
}

async function scopedEmployees(ctx: AuthContext, template: AnyDoc, ids: string[], range: { fromDate?: string; toDate?: string }): Promise<AnyDoc[]> {
  const { filter } = await candidateFilter(ctx, template, range);
  const unique = [...new Set(ids)];
  const emps = await Employee.find({ ...filter, _id: { $in: unique.map((id) => new Types.ObjectId(id)) } }).lean<AnyDoc[]>();
  if (emps.length !== unique.length) {
    throw AppError.badRequest(
      `${unique.length - emps.length} of the chosen employees can't get this letter (not found, outside your branches, or not matching the letter's dates). Press Go again and choose again.`,
      "EMPLOYEE_NOT_ELIGIBLE"
    );
  }
  return emps;
}

async function activeTemplate(ctx: AuthContext, id: string): Promise<AnyDoc> {
  const t = await findTemplate(ctx.businessId, id);
  if (t.status !== "ACTIVE") throw AppError.badRequest(`The template "${t.name}" is inactive`, "TEMPLATE_INACTIVE");
  return t;
}

/** One employee's letter as it would be issued, without saving or numbering it. */
export async function previewLetter(ctx: AuthContext, input: z.infer<typeof letterPreviewSchema>) {
  const template = await activeTemplate(ctx, input.templateId);
  const [emp] = await scopedEmployees(ctx, template, [input.employeeId], input);
  const lc = await letterContext(ctx.businessId, template, [emp]);
  const values = letterValues(template, emp, lc, {
    letterNo: "(numbered on save)",
    letterDate: day(input.letterDate),
    from: input.fromDate ? day(input.fromDate) : null,
    to: input.toDate ? day(input.toDate) : null,
  });
  return { employeeName: emp.name as string, html: fillLetter(template.body ?? "", values), ...frame(template) };
}

/** Issues the template's letter to each chosen employee, numbered from the HR letter series, in one transaction. */
export async function issueLetters(ctx: AuthContext, input: z.infer<typeof issueLettersSchema>, opts: { approved?: boolean } = {}) {
  const template = await activeTemplate(ctx, input.templateId);
  const emps = await scopedEmployees(ctx, template, input.employeeIds, input);
  emps.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  if (!opts.approved) {
    const who = emps.map((e) => `${e.employeeCode} ${e.name}`);
    const held = await holdForApproval(ctx, {
      document: "hr-letter-issue",
      targetKey: `letters:${String(template._id)}:${createHash("sha1").update([...input.employeeIds].sort().join(",")).digest("hex").slice(0, 16)}`,
      summary: `Issue ${template.name} to ${emps.length} employee(s)`,
      details: [
        { label: "Letter template", value: `${template.code} ${template.name}` },
        { label: "Letter date", value: input.letterDate },
        ...(input.fromDate || input.toDate ? [{ label: "Period", value: `${input.fromDate || "…"} to ${input.toDate || "…"}` }] : []),
        { label: "Employees", value: who.length > 12 ? `${who.slice(0, 12).join(", ")} and ${who.length - 12} more` : who.join(", ") },
      ],
      payload: input,
    });
    if (held) return held;
  }
  const lc = await letterContext(ctx.businessId, template, emps);
  const letterDate = day(input.letterDate);
  const from = input.fromDate ? day(input.fromDate) : null;
  const to = input.toDate ? day(input.toDate) : null;
  const user = await User.findById(ctx.userId, { name: 1 }).lean<AnyDoc>();

  let created: AnyDoc[] = [];
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const counter = await MasterCounter.findOneAndUpdate({ businessId: ctx.businessId, entityType: LETTER_SERIES }, { $inc: { lastNumber: emps.length } }, { returnDocument: "after", upsert: true, session });
      const first = (counter.lastNumber as number) - emps.length + 1;
      const docs = emps.map((emp, i) => {
        const letterNo = `${LETTER_PREFIX}-${String(first + i).padStart(6, "0")}`;
        const values = letterValues(template, emp, lc, { letterNo, letterDate, from, to });
        return {
          businessId: ctx.businessId,
          letterNo,
          letterDate,
          templateId: template._id,
          templateCode: template.code,
          templateName: template.name,
          letterType: template.letterType,
          employeeId: emp._id,
          employeeCode: emp.employeeCode,
          employeeName: emp.name,
          departmentName: values.text.Department,
          designationName: values.text.Designation,
          html: fillLetter(template.body ?? "", values),
          status: "ISSUED",
          createdBy: ctx.userId,
          createdByName: user?.name ?? "",
        };
      });
      created = await IssuedLetter.insertMany(docs, { session });
    });
  } finally {
    await session.endSession();
  }
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "CREATE",
    module: "hr.letters",
    documentType: "IssuedLetter",
    documentId: template._id,
    newValue: { template: `${template.code} ${template.name}`, letters: created.map((l) => `${l.letterNo} ${l.employeeCode}`) },
    reason: "Letters issued",
  });
  return { issued: created.length, ids: created.map((l) => String(l._id)), letterNos: created.map((l) => l.letterNo as string) };
}

/* ------------------------------------------------------------------ */
/* Issued letters                                                      */
/* ------------------------------------------------------------------ */

function letterScope(ctx: AuthContext): Promise<Record<string, unknown>> | Record<string, unknown> {
  if (ctx.permissions.includes("*") || ctx.branchIds.length === 0) return { businessId: ctx.businessId };
  return Employee.distinct("_id", { businessId: ctx.businessId, branchId: { $in: ctx.branchIds } }).then((ids) => ({ businessId: ctx.businessId, employeeId: { $in: ids } }));
}

const listRow = (l: AnyDoc) => ({
  id: String(l._id),
  letterNo: l.letterNo as string,
  letterDate: l.letterDate as Date,
  letterType: l.letterType as string,
  templateId: String(l.templateId),
  templateName: l.templateName as string,
  employeeId: String(l.employeeId),
  employeeCode: l.employeeCode as string,
  employeeName: l.employeeName as string,
  department: l.departmentName as string,
  designation: l.designationName as string,
  status: l.status as string,
  cancelReason: (l.cancelReason as string) ?? "",
  createdAt: l.createdAt as Date,
  createdByName: (l.createdByName as string) ?? "",
});

export async function listIssuedLetters(ctx: AuthContext, p: z.infer<typeof issuedListSchema>) {
  const filter: Record<string, unknown> = { ...(await letterScope(ctx)) };
  if (p.templateId) filter.templateId = new Types.ObjectId(p.templateId);
  if (p.letterType) filter.letterType = p.letterType;
  if (p.status) filter.status = p.status;
  if (p.employeeId) filter.employeeId = new Types.ObjectId(p.employeeId);
  const range: Record<string, Date> = {};
  if (p.fromDate) range.$gte = day(p.fromDate);
  if (p.toDate) range.$lte = day(p.toDate);
  if (Object.keys(range).length > 0) filter.letterDate = range;
  if (p.query) {
    const rx = { $regex: escapeRegex(p.query), $options: "i" };
    filter.$or = [{ letterNo: rx }, { employeeName: rx }, { employeeCode: rx }, { templateName: rx }];
  }
  const [rows, total] = await Promise.all([
    IssuedLetter.find(filter, { html: 0 }).sort({ createdAt: -1, letterNo: -1 }).skip((p.page - 1) * p.pageSize).limit(p.pageSize).lean<AnyDoc[]>(),
    IssuedLetter.countDocuments(filter),
  ]);
  return { items: rows.map(listRow), total };
}

/** Letters with their bodies and frames, for printing; in the order asked. */
export async function lettersForPrint(ctx: AuthContext, ids: string[]) {
  const valid = [...new Set(ids)].filter((id) => Types.ObjectId.isValid(id)).slice(0, 500);
  if (valid.length === 0) throw AppError.badRequest("Choose the letters to print", "NO_LETTERS");
  const rows = await IssuedLetter.find({ ...(await letterScope(ctx)), _id: { $in: valid } }).lean<AnyDoc[]>();
  const templates = await LetterTemplate.find({ businessId: ctx.businessId, _id: { $in: rows.map((r) => r.templateId) } }, { headerImageAt: 1, footerImageAt: 1 }).lean<AnyDoc[]>();
  const frames = new Map(templates.map((t) => [String(t._id), frame(t)]));
  const byId = new Map(rows.map((r) => [String(r._id), r]));
  return {
    items: valid
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((l) => ({ ...listRow(l), html: l.html as string, ...(frames.get(String(l.templateId)) ?? { headerUrl: null, footerUrl: null }) })),
  };
}

export async function cancelIssuedLetter(ctx: AuthContext, id: string, input: z.infer<typeof cancelLetterSchema>) {
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Letter not found");
  const letter = await IssuedLetter.findOne({ ...(await letterScope(ctx)), _id: id }).lean<AnyDoc>();
  if (!letter) throw AppError.notFound("Letter not found");
  if (letter.status === "CANCELLED") throw AppError.badRequest(`${letter.letterNo} is already cancelled`, "ALREADY_CANCELLED");
  const res = await IssuedLetter.updateOne(
    { _id: letter._id, businessId: ctx.businessId, status: "ISSUED" },
    { status: "CANCELLED", cancelledAt: new Date(), cancelledBy: ctx.userId, cancelReason: input.reason }
  );
  if (res.modifiedCount === 0) throw AppError.badRequest(`${letter.letterNo} is already cancelled`, "ALREADY_CANCELLED");
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.letters",
    documentType: "IssuedLetter",
    documentId: letter._id,
    oldValue: { status: "ISSUED" },
    newValue: { status: "CANCELLED", reason: input.reason },
    reason: `Letter ${letter.letterNo} cancelled`,
  });
  return { id: String(letter._id), letterNo: letter.letterNo as string, status: "CANCELLED" };
}

/**
 * What Letter Generation's dropdowns offer: active templates and the
 * departments, designations, grades and locations in use. Served from here
 * so the screen needs no rights on those masters (branches are an ERP master).
 */
export async function letterGenerationOptions(ctx: AuthContext) {
  const scoped: Record<string, unknown> = { businessId: ctx.businessId, deletedAt: null };
  if (!ctx.permissions.includes("*") && ctx.branchIds.length > 0) scoped.branchId = { $in: ctx.branchIds };
  const [templates, deptIds, desigIds, gradeIds, branchIds] = await Promise.all([
    LetterTemplate.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }, { code: 1, name: 1, letterType: 1 }).sort({ name: 1 }).lean<AnyDoc[]>(),
    Employee.distinct("departmentId", scoped),
    Employee.distinct("designationId", scoped),
    Employee.distinct("gradeId", scoped),
    Employee.distinct("branchId", scoped),
  ]);
  const list = async (model: mongoose.Model<AnyDoc>, ids: unknown[]) =>
    (await model.find({ businessId: ctx.businessId, _id: { $in: ids.filter(Boolean) } }, { name: 1 }).sort({ name: 1 }).lean<AnyDoc[]>()).map((r) => ({ id: String(r._id), name: r.name as string }));
  const [departments, designations, grades, branches] = await Promise.all([list(HrDepartment, deptIds), list(Designation, desigIds), list(HrGrade, gradeIds), list(Branch, branchIds)]);
  return {
    templates: templates.map((t) => ({ id: String(t._id), code: t.code as string, name: t.name as string, letterType: t.letterType as string })),
    departments,
    designations,
    grades,
    branches,
  };
}
