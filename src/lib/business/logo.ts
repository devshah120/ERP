import type { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { Business } from "@/models/Business";
import { recordAudit } from "@/lib/services/auditService";
import { detectFileType } from "@/lib/storage/service";
import type { AuthContext } from "@/lib/auth/context";

/*
 * The workspace's logo, printed on payslips (screen and PDF). Kept on the
 * Business record (`logoData`, never selected by default) so it can't be
 * removed from Storage by accident; `logoUrl` changes with every upload so
 * browsers don't show an old copy.
 */

export const MAX_LOGO_BYTES = 1024 * 1024; // 1 MB

export interface BusinessLogo {
  bytes: Buffer;
  mimeType: "image/png" | "image/jpeg";
}

/** The logo, or null when the workspace has none. */
export async function loadBusinessLogo(businessId: Types.ObjectId): Promise<BusinessLogo | null> {
  const doc = await Business.findById(businessId, { logoData: 1, logoMimeType: 1 }).select("+logoData").lean<{ logoData?: unknown; logoMimeType?: string }>();
  if (!doc?.logoData) return null;
  // Lean reads give a BSON Binary; normalise to a Node Buffer.
  const raw = doc.logoData as Buffer | { buffer: Buffer };
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer);
  if (bytes.length === 0) return null;
  const mimeType = doc.logoMimeType === "image/jpeg" ? "image/jpeg" : "image/png";
  return { bytes, mimeType };
}

/** Saves an uploaded logo after checking its size and real type (PNG or JPEG only: what the PDF can draw). */
export async function saveBusinessLogo(file: FormDataEntryValue | null, ctx: AuthContext, ip?: string): Promise<{ logoUrl: string }> {
  if (!(file instanceof File) || file.size === 0) throw AppError.badRequest("Choose an image to upload", "NO_FILE");
  if (file.size > MAX_LOGO_BYTES) throw AppError.badRequest("The logo must be 1 MB or smaller", "FILE_TOO_LARGE");
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = detectFileType(bytes);
  if (!type || (type.mime !== "image/png" && type.mime !== "image/jpeg")) {
    throw AppError.badRequest("Upload the logo as a PNG or JPG image", "UNSUPPORTED_FILE");
  }

  const logoUrl = `/api/business/logo?v=${Date.now()}`;
  await Business.updateOne({ _id: ctx.businessId }, { $set: { logoData: bytes, logoMimeType: type.mime, logoUrl, updatedBy: ctx.userId } });
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "settings",
    documentType: "Business",
    documentId: ctx.businessId,
    newValue: { logo: `${file.name || "logo"} (${bytes.length} bytes)` },
    ip,
  });
  return { logoUrl };
}

export async function removeBusinessLogo(ctx: AuthContext, ip?: string): Promise<void> {
  await Business.updateOne({ _id: ctx.businessId }, { $set: { logoData: null, logoMimeType: "", logoUrl: "", updatedBy: ctx.userId } });
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "settings",
    documentType: "Business",
    documentId: ctx.businessId,
    newValue: { logo: "removed" },
    ip,
  });
}
