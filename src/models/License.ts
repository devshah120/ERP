import { Schema, model, models, Types } from "mongoose";

/**
 * One issued or activated licence. Everything about it (the key, modules,
 * limits, dates, who got it) is inside `enc`, an AES-256-GCM block; only the
 * workspace it belongs to stays readable, so the row can be found.
 * `businessId` is empty for a key issued for an on-premise customer, which
 * has no workspace on this server.
 */
export interface ILicense {
  _id: Types.ObjectId;
  businessId: Types.ObjectId | null;
  /** Encrypted JSON of the licence record (see `LicenceRecord` in lib/licence/service.ts). */
  enc: string;
  createdAt: Date;
  updatedAt: Date;
}

const licenseSchema = new Schema<ILicense>(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", default: null, index: true },
    enc: { type: String, required: true },
  },
  { timestamps: true }
);

export const License = models.License ?? model<ILicense>("License", licenseSchema);
