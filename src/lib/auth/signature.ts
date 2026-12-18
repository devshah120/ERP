import type { ClientSession, Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { detectFileType } from "@/lib/storage/service";
import { recordAudit } from "@/lib/services/auditService";
import type { AuthContext } from "@/lib/auth/context";
import { UserSignature } from "@/models/signature";

/*
 * Every user's own signature: drawn on the My signature screen (sent as a PNG)
 * or uploaded as a JPG / PNG. Only the user changes their own; documents copy
 * it with signatureBytes() at the moment they are signed.
 */

export const MAX_SIGNATURE_BYTES = 512 * 1024;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDoc = any;

function bytesOf(doc: AnyDoc): Buffer {
  const raw = doc.data as Buffer | { buffer: Buffer };
  return Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer);
}

/** Whether the signed-in user has a signature, and when it was last set. */
export async function mySignatureInfo(ctx: AuthContext) {
  const doc = await UserSignature.findOne({ businessId: ctx.businessId, userId: ctx.userId }, { updatedAt: 1 }).lean<AnyDoc>();
  return { hasSignature: Boolean(doc), updatedAt: doc?.updatedAt ? new Date(doc.updatedAt).toISOString() : null };
}

export async function readMySignature(ctx: AuthContext) {
  const doc = await UserSignature.findOne({ businessId: ctx.businessId, userId: ctx.userId }).select("+data").lean<AnyDoc>();
  if (!doc) throw AppError.notFound("You have not set a signature yet", "NO_SIGNATURE");
  return { data: bytesOf(doc), mimeType: doc.mimeType as string, fileName: `signature.${doc.mimeType === "image/png" ? "png" : "jpg"}` };
}

export async function saveMySignature(ctx: AuthContext, file: unknown) {
  if (!(file instanceof File) || file.size === 0) throw AppError.badRequest("Draw or choose a signature", "NO_FILE");
  if (file.size > MAX_SIGNATURE_BYTES) throw AppError.badRequest("The signature image is larger than 512 KB", "FILE_TOO_LARGE");
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = detectFileType(bytes);
  if (!type || !type.mime.startsWith("image/")) throw AppError.badRequest("The signature must be a JPG or PNG image", "UNSUPPORTED_FILE");
  const had = await UserSignature.exists({ businessId: ctx.businessId, userId: ctx.userId });
  await UserSignature.updateOne(
    { businessId: ctx.businessId, userId: ctx.userId },
    { $set: { mimeType: type.mime, size: bytes.length, data: bytes } },
    { upsert: true }
  );
  await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: had ? "UPDATE" : "CREATE", module: "users", documentType: "UserSignature", documentId: ctx.userId, reason: had ? "Signature changed" : "Signature set" });
  return mySignatureInfo(ctx);
}

export async function removeMySignature(ctx: AuthContext) {
  const res = await UserSignature.deleteOne({ businessId: ctx.businessId, userId: ctx.userId });
  if (res.deletedCount) await recordAudit({ businessId: ctx.businessId, userId: ctx.userId, action: "DELETE", module: "users", documentType: "UserSignature", documentId: ctx.userId, reason: "Signature removed" });
  return { hasSignature: false, updatedAt: null };
}

/** A user's signature to copy onto a document being signed, or null when they have none. */
export async function signatureBytes(businessId: Types.ObjectId, userId: Types.ObjectId, session?: ClientSession): Promise<{ bytes: Buffer; mime: string } | null> {
  const q = UserSignature.findOne({ businessId, userId }).select("+data");
  const doc = await (session ? q.session(session) : q).lean<AnyDoc>();
  return doc ? { bytes: bytesOf(doc), mime: doc.mimeType as string } : null;
}
