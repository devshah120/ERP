import { Schema, model, models, type Model } from "mongoose";

/**
 * A report a user built in the Custom Report Builder (HRMS): which fields of
 * which modules, the filters, grouping and calculations, saved so it can be
 * opened, changed and generated again. Only the configuration is stored; the
 * figures are always worked out afresh from the live records.
 *
 * PRIVATE reports are seen by their author only; SHARED ones by everyone who
 * can open Custom Reports. Running a report still checks the reader's own
 * rights field by field, so sharing never reveals data a reader can't see.
 */
const ruleSchema = new Schema(
  { field: { type: String, required: true }, op: { type: String, required: true }, value: { type: String, default: "" }, value2: { type: String, default: "" } },
  { _id: false }
);

const customReportSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: "" },
    category: { type: String, enum: ["EMPLOYEE", "CONTRACTOR"], required: true },
    modules: { type: [String], default: [] },
    columns: {
      type: [new Schema({ key: { type: String, required: true }, label: { type: String, default: "" }, width: { type: Number, default: 0 } }, { _id: false })],
      default: [],
    },
    displayType: { type: String, enum: ["SUMMARY", "DETAILED"], default: "DETAILED" },
    period: { kind: { type: String, default: "THIS_MONTH" }, from: { type: String, default: "" }, to: { type: String, default: "" } },
    filters: { type: [new Schema({ match: { type: String, enum: ["ALL", "ANY"], default: "ALL" }, rules: { type: [ruleSchema], default: [] } }, { _id: false })], default: [] },
    groupBy: { type: [String], default: [] },
    aggregations: { type: [new Schema({ field: { type: String, required: true }, fn: { type: String, required: true } }, { _id: false })], default: [] },
    sort: { type: new Schema({ field: String, dir: { type: String, enum: ["asc", "desc"] } }, { _id: false }), default: null },
    includeExited: { type: Boolean, default: false },
    visibility: { type: String, enum: ["PRIVATE", "SHARED"], default: "PRIVATE" },
    lastRunAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);
customReportSchema.index({ businessId: 1, deletedAt: 1, updatedAt: -1 });
customReportSchema.index({ businessId: 1, createdBy: 1, deletedAt: 1 });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const CustomReport: Model<any> = models.CustomReport ?? model("CustomReport", customReportSchema);
