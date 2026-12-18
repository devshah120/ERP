import { Schema, model, models, type Model } from "mongoose";

/**
 * A user's own signature (drawn or uploaded on My signature), one per login.
 * Documents that are signed (visitor passes) copy the image when they are
 * signed, so changing a signature later never changes what was signed.
 * The bytes are only read when the image itself is asked for.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function defineModel(name: string, schema: Schema): Model<any> {
  return models[name] ?? model(name, schema);
}

const userSignatureSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    data: { type: Buffer, required: true, select: false },
  },
  { timestamps: true }
);
userSignatureSchema.index({ businessId: 1, userId: 1 }, { unique: true });
export const UserSignature = defineModel("UserSignature", userSignatureSchema);
