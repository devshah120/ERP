/**
 * The platform console's own records: BondByte's administrators, their
 * roles, sessions, sign-in events and the immutable administrative log, plus
 * internal notes and tags about each organization.
 *
 * None of these are workspace data. Workspace routes never read them and no
 * workspace query can reach them (they carry no tenant scope except
 * PlatformOrgProfile / PlatformOrgNote, which only the console reads).
 */
import { Schema, model, models, Types, type Model } from "mongoose";

// ── Roles ───────────────────────────────────────────────────────────────────

export interface IPlatformRole {
  _id: Types.ObjectId;
  key: string;
  name: string;
  description: string;
  permissions: string[];
  /** Seeded roles: can't be deleted; the Platform Owner's can't be edited either. */
  system: boolean;
  /** Catalog version the role's grants were last brought up to (see ensureSystemRoles). */
  catalogVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

const platformRoleSchema = new Schema<IPlatformRole>(
  {
    key: { type: String, required: true, unique: true, uppercase: true, trim: true, match: /^[A-Z0-9_]{2,40}$/ },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: "", maxlength: 300 },
    permissions: { type: [String], default: [] },
    system: { type: Boolean, default: false },
    catalogVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const PlatformRole: Model<IPlatformRole> =
  models.PlatformRole ?? model<IPlatformRole>("PlatformRole", platformRoleSchema);

// ── Administrators ──────────────────────────────────────────────────────────

export const PLATFORM_ADMIN_STATUSES = ["ACTIVE", "DISABLED"] as const;
export type PlatformAdminStatus = (typeof PLATFORM_ADMIN_STATUSES)[number];

export interface IPlatformAdmin {
  _id: Types.ObjectId;
  email: string;
  name: string;
  roleKey: string;
  status: PlatformAdminStatus;
  /** The Platform Owner: the env-configured account. Only one, and nobody else can change it. */
  isOwner: boolean;
  /** bcrypt. Null for the owner until they set one in the console (the env password applies). */
  passwordHash?: string | null;
  mustChangePassword: boolean;
  passwordChangedAt?: Date | null;
  mfaEnabled: boolean;
  /** AES-GCM encrypted base32 TOTP secret. */
  mfaSecretEnc?: string | null;
  /** Secret being set up, until the first code confirms it. */
  mfaPendingEnc?: string | null;
  /** sha256 of each unused recovery code. */
  mfaRecoveryHashes?: string[];
  /** Last TOTP time step accepted, so a code can't be used twice. */
  mfaLastStep?: number | null;
  failedLoginAttempts: number;
  lockedUntil?: Date | null;
  lastLoginAt?: Date | null;
  lastLoginIp?: string | null;
  /** IPs this admin signed in from before; a new one marks the sign-in suspicious. */
  knownIps: string[];
  createdById?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const platformAdminSchema = new Schema<IPlatformAdmin>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    roleKey: { type: String, required: true, uppercase: true },
    status: { type: String, enum: PLATFORM_ADMIN_STATUSES, default: "ACTIVE" },
    isOwner: { type: Boolean, default: false },
    passwordHash: { type: String, default: null, select: false },
    mustChangePassword: { type: Boolean, default: false },
    passwordChangedAt: { type: Date, default: null },
    mfaEnabled: { type: Boolean, default: false },
    mfaSecretEnc: { type: String, default: null, select: false },
    mfaPendingEnc: { type: String, default: null, select: false },
    mfaRecoveryHashes: { type: [String], default: [], select: false },
    mfaLastStep: { type: Number, default: null, select: false },
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    lastLoginIp: { type: String, default: null },
    knownIps: { type: [String], default: [] },
    createdById: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", default: null },
  },
  { timestamps: true }
);
platformAdminSchema.index({ isOwner: 1 });

export const PlatformAdmin: Model<IPlatformAdmin> =
  models.PlatformAdmin ?? model<IPlatformAdmin>("PlatformAdmin", platformAdminSchema);

// ── Sessions ────────────────────────────────────────────────────────────────

export interface IPlatformSession {
  _id: Types.ObjectId;
  adminId: Types.ObjectId;
  ip?: string;
  userAgent?: string;
  lastSeenAt: Date;
  expiresAt: Date;
  revokedAt?: Date | null;
  revokedReason?: string | null;
  createdAt: Date;
}

const platformSessionSchema = new Schema<IPlatformSession>(
  {
    adminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true },
    ip: { type: String },
    userAgent: { type: String },
    lastSeenAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
platformSessionSchema.index({ adminId: 1, revokedAt: 1 });
// Rows go a day after they lapse, so "recently ended" sessions stay visible for a while.
platformSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

export const PlatformSession: Model<IPlatformSession> =
  models.PlatformSession ?? model<IPlatformSession>("PlatformSession", platformSessionSchema);

// ── Sign-in and security events ─────────────────────────────────────────────

export const PLATFORM_SECURITY_EVENTS = [
  "LOGIN_SUCCESS",
  "LOGIN_FAILED",
  "MFA_REQUIRED",
  "MFA_FAILED",
  "ACCOUNT_LOCKED",
  "IP_BLOCKED",
  "LOGOUT",
  "SESSION_REVOKED",
  "PASSWORD_CHANGED",
  "MFA_ENABLED",
  "MFA_DISABLED",
  "RECOVERY_CODE_USED",
] as const;
export type PlatformSecurityEvent = (typeof PLATFORM_SECURITY_EVENTS)[number];

export interface IPlatformLoginEvent {
  _id: Types.ObjectId;
  adminId?: Types.ObjectId | null;
  email: string;
  event: PlatformSecurityEvent;
  ip?: string;
  userAgent?: string;
  reason?: string;
  /** Sign-in from an IP this admin never used before. */
  suspicious: boolean;
  createdAt: Date;
}

const platformLoginEventSchema = new Schema<IPlatformLoginEvent>(
  {
    adminId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", default: null },
    email: { type: String, required: true, lowercase: true, trim: true },
    event: { type: String, enum: PLATFORM_SECURITY_EVENTS, required: true },
    ip: { type: String },
    userAgent: { type: String },
    reason: { type: String },
    suspicious: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
platformLoginEventSchema.index({ createdAt: -1 });
platformLoginEventSchema.index({ adminId: 1, createdAt: -1 });
platformLoginEventSchema.index({ event: 1, createdAt: -1 });

export const PlatformLoginEvent: Model<IPlatformLoginEvent> =
  models.PlatformLoginEvent ?? model<IPlatformLoginEvent>("PlatformLoginEvent", platformLoginEventSchema);

// ── Administrative log (immutable) ──────────────────────────────────────────

export interface IPlatformAuditLog {
  _id: Types.ObjectId;
  actorId?: Types.ObjectId | null;
  actorEmail: string;
  actorRole: string;
  /** "org.suspended", "admin.created", "subscription.changed" … */
  action: string;
  targetType: string;
  targetId?: string | null;
  targetLabel?: string | null;
  /** The organization concerned, if any (for the organization's Activity tab). */
  businessId?: Types.ObjectId | null;
  before?: unknown;
  after?: unknown;
  ip?: string;
  userAgent?: string;
  success: boolean;
  message?: string;
  createdAt: Date;
}

const platformAuditLogSchema = new Schema<IPlatformAuditLog>(
  {
    actorId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", default: null },
    actorEmail: { type: String, required: true },
    actorRole: { type: String, default: "" },
    action: { type: String, required: true },
    targetType: { type: String, required: true },
    targetId: { type: String, default: null },
    targetLabel: { type: String, default: null },
    businessId: { type: Schema.Types.ObjectId, ref: "Business", default: null },
    before: { type: Schema.Types.Mixed },
    after: { type: Schema.Types.Mixed },
    ip: { type: String },
    userAgent: { type: String },
    success: { type: Boolean, default: true },
    message: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
platformAuditLogSchema.index({ createdAt: -1 });
platformAuditLogSchema.index({ businessId: 1, createdAt: -1 });
platformAuditLogSchema.index({ actorId: 1, createdAt: -1 });
platformAuditLogSchema.index({ action: 1, createdAt: -1 });

// Append-only: every update and delete path is refused at the model layer.
function refuseChange(): never {
  throw new Error("PlatformAuditLog is append-only");
}
for (const op of [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "findOneAndReplace",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
] as const) {
  platformAuditLogSchema.pre(op, refuseChange);
}
platformAuditLogSchema.pre("save", function () {
  if (!this.isNew) refuseChange();
});

export const PlatformAuditLog: Model<IPlatformAuditLog> =
  models.PlatformAuditLog ?? model<IPlatformAuditLog>("PlatformAuditLog", platformAuditLogSchema);

// ── Settings (one document per section) ─────────────────────────────────────

export interface IPlatformSetting {
  _id: Types.ObjectId;
  key: string;
  value: Record<string, unknown>;
  updatedById?: Types.ObjectId | null;
  updatedAt: Date;
}

const platformSettingSchema = new Schema<IPlatformSetting>(
  {
    key: { type: String, required: true, unique: true },
    value: { type: Schema.Types.Mixed, default: {} },
    updatedById: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", default: null },
  },
  { timestamps: { createdAt: false, updatedAt: true }, minimize: false }
);

export const PlatformSetting: Model<IPlatformSetting> =
  models.PlatformSetting ?? model<IPlatformSetting>("PlatformSetting", platformSettingSchema);

// ── Internal organization profile, notes ────────────────────────────────────

export interface IPlatformOrgProfile {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  tags: string[];
  accountManagerId?: Types.ObjectId | null;
  updatedAt: Date;
}

const platformOrgProfileSchema = new Schema<IPlatformOrgProfile>(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true, unique: true },
    tags: { type: [String], default: [] },
    accountManagerId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", default: null },
  },
  { timestamps: { createdAt: false, updatedAt: true } }
);
platformOrgProfileSchema.index({ tags: 1 });
platformOrgProfileSchema.index({ accountManagerId: 1 });

export const PlatformOrgProfile: Model<IPlatformOrgProfile> =
  models.PlatformOrgProfile ?? model<IPlatformOrgProfile>("PlatformOrgProfile", platformOrgProfileSchema);

export interface IPlatformOrgNote {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  authorId: Types.ObjectId;
  authorName: string;
  body: string;
  pinned: boolean;
  deletedAt?: Date | null;
  createdAt: Date;
}

const platformOrgNoteSchema = new Schema<IPlatformOrgNote>(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    authorId: { type: Schema.Types.ObjectId, ref: "PlatformAdmin", required: true },
    authorName: { type: String, required: true },
    body: { type: String, required: true, maxlength: 4000 },
    pinned: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
platformOrgNoteSchema.index({ businessId: 1, deletedAt: 1, createdAt: -1 });

export const PlatformOrgNote: Model<IPlatformOrgNote> =
  models.PlatformOrgNote ?? model<IPlatformOrgNote>("PlatformOrgNote", platformOrgNoteSchema);
