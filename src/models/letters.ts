import { Schema, model, models, type Model } from "mongoose";
import { defineMasterModel } from "./shared/masterSchema";
import { LETTER_TYPES, LETTER_IMAGE_SLOTS } from "@/lib/hr/letterFields";

/*
 * HR letters (src/lib/hr/letters.ts): templates HR designs once and letters
 * issued from them to employees. Every collection is tenant-scoped by businessId.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function defineModel(name: string, schema: Schema): Model<any> {
  return models[name] ?? model(name, schema);
}

/**
 * A letter's design: HTML with {{Field}} placeholders (cleaned on save by
 * sanitizeLetterHtml) and up to four images kept in LetterTemplateImage. The
 * *ImageAt stamps say an image exists and version its URL.
 */
export const LetterTemplate = defineMasterModel(
  "LetterTemplate",
  {
    code: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    letterType: { type: String, enum: LETTER_TYPES, required: true },
    body: { type: String, default: "" },
    headerImageAt: { type: Date, default: null },
    stampImageAt: { type: Date, default: null },
    footerImageAt: { type: Date, default: null },
    signatureImageAt: { type: Date, default: null },
  },
  { uniqueField: "code", indexes: [{ letterType: 1 }] }
);

/** One image of a template (header, stamp, footer or signature); bytes only read when the image is asked for. */
export const LetterTemplateImage = defineModel(
  "LetterTemplateImage",
  new Schema(
    {
      businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
      templateId: { type: Schema.Types.ObjectId, ref: "LetterTemplate", required: true },
      slot: { type: String, enum: LETTER_IMAGE_SLOTS, required: true },
      mimeType: { type: String, required: true },
      size: { type: Number, required: true },
      data: { type: Buffer, required: true, select: false },
      updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    },
    { timestamps: true }
  ).index({ businessId: 1, templateId: 1, slot: 1 }, { unique: true })
);

export const ISSUED_LETTER_STATUSES = ["ISSUED", "CANCELLED"] as const;

/**
 * A letter given to an employee. `html` is the body as it was filled in on
 * the day, so a reprint reads the same even after the template or the
 * employee changes; header and footer images are the template's current ones.
 */
export const IssuedLetter = defineModel(
  "IssuedLetter",
  new Schema(
    {
      businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
      letterNo: { type: String, required: true, trim: true },
      letterDate: { type: Date, required: true },
      templateId: { type: Schema.Types.ObjectId, ref: "LetterTemplate", required: true },
      templateCode: { type: String, default: "" },
      templateName: { type: String, default: "" },
      letterType: { type: String, enum: LETTER_TYPES, required: true },
      employeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
      employeeCode: { type: String, default: "" },
      employeeName: { type: String, default: "" },
      departmentName: { type: String, default: "" },
      designationName: { type: String, default: "" },
      html: { type: String, required: true },
      status: { type: String, enum: ISSUED_LETTER_STATUSES, default: "ISSUED" },
      cancelledAt: { type: Date, default: null },
      cancelledBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
      cancelReason: { type: String, trim: true, default: "" },
      createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
      createdByName: { type: String, default: "" },
    },
    { timestamps: true }
  )
    .index({ businessId: 1, letterNo: 1 }, { unique: true })
    .index({ businessId: 1, createdAt: -1 })
    .index({ businessId: 1, employeeId: 1, templateId: 1 })
);
