import { Schema, model, models, type Model } from "mongoose";

/**
 * Visitor management (HRMS). The security desk records a visitor at the gate
 * (`VisitorPass`, status PENDING) and the employee they came to meet approves
 * or rejects the visit from My Workspace → My Visitors; the desk then lets
 * them in (APPROVED) and checks them out when they leave (CHECKED_OUT).
 *
 * The visitor's photo and ID proof scan live in `VisitorFile`, not on the
 * pass, so lists never carry the bytes. Every collection is tenant-scoped by
 * businessId.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function defineModel(name: string, schema: Schema): Model<any> {
  return models[name] ?? model(name, schema);
}

/** PENDING: waiting for the host. APPROVED: allowed in (inside until checked out). */
export const VISITOR_STATUSES = ["PENDING", "APPROVED", "REJECTED", "CHECKED_OUT", "CANCELLED"] as const;
export type VisitorStatus = (typeof VISITOR_STATUSES)[number];
export const VISITOR_ID_PROOFS = ["AADHAAR", "PAN", "DRIVING_LICENCE", "PASSPORT", "VOTER_ID", "COMPANY_ID", "OTHER"] as const;
export const VISITOR_PURPOSES = ["MEETING", "INTERVIEW", "DELIVERY", "VENDOR", "SERVICE", "PERSONAL", "OTHER"] as const;
/** HOST: the person being met decided. DESK: someone with hr-visitors.approve decided for them (e.g. confirmed on the phone). */
export const VISITOR_DECIDED_AS = ["HOST", "DESK"] as const;
/** SECURITY_SIGN / HOST_SIGN: the entering user's and the approver's signatures, copied when they signed. */
export const VISITOR_FILE_KINDS = ["PHOTO", "ID_PROOF", "SECURITY_SIGN", "HOST_SIGN"] as const;
export type VisitorFileKind = (typeof VISITOR_FILE_KINDS)[number];

const visitorPassSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    /** VP-000001, one series per workspace. */
    passNumber: { type: String, required: true },
    status: { type: String, enum: VISITOR_STATUSES, default: "PENDING" },

    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, default: "", trim: true },
    mobile: { type: String, default: "", trim: true },
    email: { type: String, default: "", trim: true },
    companyName: { type: String, default: "", trim: true },
    /** Street / area; the rest of the address in its own fields. */
    address: { type: String, default: "", trim: true },
    city: { type: String, default: "", trim: true },
    state: { type: String, default: "", trim: true },
    pincode: { type: String, default: "", trim: true },
    country: { type: String, default: "", trim: true },
    idProofType: { type: String, enum: VISITOR_ID_PROOFS, required: true },
    idProofNumber: { type: String, default: "", trim: true },

    /** Whom to meet. Name, code and department are kept as they were at the visit. */
    hostEmployeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    hostName: { type: String, default: "" },
    hostCode: { type: String, default: "" },
    hostDepartment: { type: String, default: "" },

    purpose: { type: String, enum: VISITOR_PURPOSES, default: "MEETING" },
    purposeNote: { type: String, default: "", trim: true },
    /** Visitors in the group, this one included. */
    personCount: { type: Number, default: 1, min: 1 },
    companions: { type: String, default: "", trim: true },
    vehicleNumber: { type: String, default: "", trim: true },
    /** Laptop, bags… carried in, checked again on the way out. */
    belongings: { type: String, default: "", trim: true },
    badgeNumber: { type: String, default: "", trim: true },
    remarks: { type: String, default: "", trim: true },

    checkInAt: { type: Date, required: true },
    expectedOutAt: { type: Date, default: null },
    checkOutAt: { type: Date, default: null },
    checkOutNote: { type: String, default: "" },

    /** When the photo / ID scan was last set; null = none. Also versions the image URL. */
    photoUpdatedAt: { type: Date, default: null },
    idProofUpdatedAt: { type: Date, default: null },
    /** When the signatures were copied onto the pass; null = the signer had no signature. */
    securitySignedAt: { type: Date, default: null },
    hostSignedAt: { type: Date, default: null },

    decidedAt: { type: Date, default: null },
    decidedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    decidedByName: { type: String, default: "" },
    decidedAs: { type: String, enum: [...VISITOR_DECIDED_AS, null], default: null },
    decisionNote: { type: String, default: "" },
    cancelReason: { type: String, default: "" },

    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    createdByName: { type: String, default: "" },
    checkedOutBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, optimisticConcurrency: true }
);
visitorPassSchema.index({ businessId: 1, passNumber: 1 }, { unique: true });
visitorPassSchema.index({ businessId: 1, status: 1, checkInAt: -1 });
visitorPassSchema.index({ businessId: 1, hostEmployeeId: 1, checkInAt: -1 });
visitorPassSchema.index({ businessId: 1, mobile: 1, checkInAt: -1 });
export const VisitorPass = defineModel("VisitorPass", visitorPassSchema);

/** A visitor's photo or ID proof scan: one of each per pass. */
const visitorFileSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    passId: { type: Schema.Types.ObjectId, ref: "VisitorPass", required: true },
    kind: { type: String, enum: VISITOR_FILE_KINDS, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    data: { type: Buffer, required: true, select: false },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);
visitorFileSchema.index({ businessId: 1, passId: 1, kind: 1 }, { unique: true });
export const VisitorFile = defineModel("VisitorFile", visitorFileSchema);
