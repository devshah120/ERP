import { Schema, model, models } from "mongoose";

/**
 * The recycle bin: one entry per record per delete or edit, holding the full
 * record as it was (raw, so ids, decimals and dates keep their types). The
 * Recover screen restores from here. Nothing is purged automatically.
 */
const deletedRecordSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    /** Records removed by one action share it, and are restored together. */
    batchId: { type: String, required: true },
    /** 0 = the record the user acted on; 1 = taken along with it. */
    order: { type: Number, default: 0 },
    kind: { type: String, enum: ["DELETE", "UPDATE"], required: true },
    /** Deleted outright (draft documents, roles, files): restoring inserts it again. */
    hard: { type: Boolean, default: false },
    resource: { type: String, required: true },
    label: { type: String, required: true },
    modelName: { type: String, required: true },
    documentId: { type: Schema.Types.ObjectId, required: true },
    code: { type: String, default: "" },
    codeField: { type: String, default: "" },
    name: { type: String, default: "" },
    before: { type: Schema.Types.Mixed, required: true },
    /** For edits: the new values of the fields that changed. */
    after: { type: Schema.Types.Mixed, default: null },
    changedFields: { type: [String], default: [] },
    /** Records the deleted id was removed from, to put back on restore. */
    links: { type: [{ modelName: String, field: String, ids: [Schema.Types.ObjectId], _id: false }], default: [] },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    restoredAt: { type: Date, default: null },
    restoredBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, minimize: false }
);
deletedRecordSchema.index({ businessId: 1, restoredAt: 1, createdAt: -1 });
deletedRecordSchema.index({ businessId: 1, batchId: 1 });

export const DeletedRecord = models.DeletedRecord ?? model("DeletedRecord", deletedRecordSchema);
