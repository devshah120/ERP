import { Schema, model, models, type Model } from "mongoose";

/**
 * Geofencing (HRMS). Admins draw circles or polygons on the map and assign
 * employees to them; the Staffloom app reports the employee's positions and the
 * server works out every entry and exit itself (src/lib/geofence/*): the
 * app's own reading is never stored as an event.
 *
 * Every collection is tenant-scoped by businessId. Coordinates are WGS84
 * degrees; distances are metres. Location is personal data, so the trail
 * (`LocationPing`) expires after the workspace's retention period and the
 * live position (`EmployeeLocation`) is one row per employee, overwritten.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function defineModel(name: string, schema: Schema): Model<any> {
  return models[name] ?? model(name, schema);
}

export const GEOFENCE_TYPES = ["CIRCLE", "POLYGON"] as const;
export type GeofenceType = (typeof GEOFENCE_TYPES)[number];
export const GEOFENCE_STATUSES = ["ACTIVE", "INACTIVE"] as const;
/** WORKPLACE: where assigned people are meant to be (alerts when they leave or stay away). RESTRICTED: where they must not go (alerts when they enter). */
export const GEOFENCE_PURPOSES = ["WORKPLACE", "RESTRICTED"] as const;
export type GeofencePurpose = (typeof GEOFENCE_PURPOSES)[number];
export const GEOFENCE_EVENT_TYPES = ["ENTRY", "EXIT"] as const;
export type GeofenceEventType = (typeof GEOFENCE_EVENT_TYPES)[number];
export const PRESENCE_STATES = ["UNKNOWN", "INSIDE", "OUTSIDE"] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];

const pointSchema = new Schema({ lat: { type: Number, required: true }, lng: { type: Number, required: true } }, { _id: false });

const geofenceSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    code: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: "" },
    type: { type: String, enum: GEOFENCE_TYPES, required: true },
    purpose: { type: String, enum: GEOFENCE_PURPOSES, default: "WORKPLACE" },
    /** Circle: the centre. Polygon: the centroid, for labels and "nearest". */
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    /** Circle radius in metres (0 for a polygon). */
    radius: { type: Number, default: 0 },
    /** Polygon corners in order, not closed (the last joins the first). */
    polygon: { type: [pointSchema], default: [] },
    /** Bounding box, for the quick "could this point be inside" test. */
    bbox: { minLat: Number, minLng: Number, maxLat: Number, maxLng: Number },
    address: { type: String, trim: true, default: "" },
    branchId: { type: Schema.Types.ObjectId, ref: "Branch", default: null },
    status: { type: String, enum: GEOFENCE_STATUSES, default: "ACTIVE" },
    entryEnabled: { type: Boolean, default: true },
    exitEnabled: { type: Boolean, default: true },
    /** Working hours: alerts and "remained outside" only count inside them. Null = always. */
    schedule: {
      type: new Schema(
        {
          days: { type: [Number], default: [1, 2, 3, 4, 5] }, // 0 = Sunday … 6 = Saturday
          start: { type: String, default: "09:00" },
          end: { type: String, default: "18:00" },
        },
        { _id: false }
      ),
      default: null,
    },
    notify: {
      type: new Schema(
        {
          onEntry: { type: Boolean, default: false },
          onExit: { type: Boolean, default: true },
          /** Tell the employee on their phone. */
          employee: { type: Boolean, default: true },
          /** Tell the employee's reporting manager. */
          manager: { type: Boolean, default: false },
          /** Named admins who get every alert for this geofence. */
          userIds: { type: [Schema.Types.ObjectId], default: [] },
          /** Alert when an assigned WORKPLACE person is outside for this long within working hours (0 = off). */
          outsideAfterMinutes: { type: Number, default: 0 },
        },
        { _id: false }
      ),
      default: () => ({}),
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
geofenceSchema.index({ businessId: 1, code: 1 }, { unique: true });
geofenceSchema.index({ businessId: 1, status: 1, deletedAt: 1 });
geofenceSchema.index({ businessId: 1, branchId: 1 });
export const Geofence = defineModel("Geofence", geofenceSchema);

/** One employee assigned to one geofence. */
const assignmentSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    geofenceId: { type: Schema.Types.ObjectId, ref: "Geofence", required: true },
    employeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    assignedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: { createdAt: "assignedAt", updatedAt: false } }
);
assignmentSchema.index({ businessId: 1, geofenceId: 1, employeeId: 1 }, { unique: true });
assignmentSchema.index({ businessId: 1, employeeId: 1 });
export const GeofenceAssignment = defineModel("GeofenceAssignment", assignmentSchema);

/**
 * Where the server thinks an employee is for one geofence, and the state
 * machine behind it: a change needs `pendingCount` confirming readings
 * (hysteresis) before it becomes an event.
 */
const presenceSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    geofenceId: { type: Schema.Types.ObjectId, ref: "Geofence", required: true },
    employeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    state: { type: String, enum: PRESENCE_STATES, default: "UNKNOWN" },
    pendingState: { type: String, enum: PRESENCE_STATES, default: null },
    pendingCount: { type: Number, default: 0 },
    /** The reading time of the first confirming reading, used as the event time. */
    pendingSince: { type: Date, default: null },
    pendingPoint: { lat: Number, lng: Number, accuracy: Number },
    /** Latest reading applied (device time, corrected): older readings don't move the state. */
    lastSampleAt: { type: Date, default: null },
    /** Metres to the boundary at the last reading: negative inside. */
    lastDistance: { type: Number, default: null },
    since: { type: Date, default: null },
    /** "Remained outside" alert already sent for the current stretch outside. */
    outsideAlertedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
presenceSchema.index({ businessId: 1, employeeId: 1, geofenceId: 1 }, { unique: true });
presenceSchema.index({ businessId: 1, geofenceId: 1, state: 1 });
export const GeofencePresence = defineModel("GeofencePresence", presenceSchema);

/** A confirmed entry or exit, worked out by the server from the reported positions. Append-only. */
const eventSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    geofenceId: { type: Schema.Types.ObjectId, ref: "Geofence", required: true },
    employeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    branchId: { type: Schema.Types.ObjectId, ref: "Branch", default: null },
    eventType: { type: String, enum: GEOFENCE_EVENT_TYPES, required: true },
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    accuracy: { type: Number, default: null },
    /** Metres to the boundary when confirmed (negative inside). */
    distance: { type: Number, default: null },
    /** When it happened: the device's reading time, corrected by the device's clock offset. */
    occurredAt: { type: Date, required: true },
    /** The reading time exactly as the device reported it. */
    deviceTimestamp: { type: Date, required: true },
    serverTimestamp: { type: Date, required: true },
    /** Device clock minus server clock when the batch arrived, in ms. */
    clockSkewMs: { type: Number, default: 0 },
    /** Arrived from the phone's offline queue more than five minutes after it happened. */
    delayed: { type: Boolean, default: false },
    withinSchedule: { type: Boolean, default: true },
    /** The first state seen when tracking started (already inside), not a crossing of the line. */
    initial: { type: Boolean, default: false },
    /** employee:geofence:type:reading id, so the same reading can never make two events. */
    idempotencyKey: { type: String, required: true },
    deviceId: { type: String, default: "" },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
eventSchema.index({ businessId: 1, idempotencyKey: 1 }, { unique: true });
eventSchema.index({ businessId: 1, occurredAt: -1 });
eventSchema.index({ businessId: 1, geofenceId: 1, occurredAt: -1 });
eventSchema.index({ businessId: 1, employeeId: 1, occurredAt: -1 });
export const GeofenceEvent = defineModel("GeofenceEvent", eventSchema);

/**
 * The location trail. Kept only when the workspace keeps history, and
 * removed by MongoDB after `expiresAt` (the retention period at the time).
 */
const pingSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    employeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    /** The id the phone gave the reading, so a re-sent batch is stored once. */
    clientId: { type: String, required: true },
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    accuracy: { type: Number, default: null },
    speed: { type: Number, default: null },
    heading: { type: Number, default: null },
    recordedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
pingSchema.index({ businessId: 1, employeeId: 1, clientId: 1 }, { unique: true });
pingSchema.index({ businessId: 1, employeeId: 1, recordedAt: -1 });
pingSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const LocationPing = defineModel("LocationPing", pingSchema);

/** The latest position per employee (overwritten), for the live map. */
const currentSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    employeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null },
    accuracy: { type: Number, default: null },
    speed: { type: Number, default: null },
    heading: { type: Number, default: null },
    recordedAt: { type: Date, default: null },
    /** Last time the phone reached the server (even with nothing new). */
    lastSyncAt: { type: Date, default: null },
    /** The phone's own report: permission, GPS on/off, tracking on/off. */
    device: {
      platform: { type: String, default: "" },
      appVersion: { type: String, default: "" },
      deviceId: { type: String, default: "" },
      permission: { type: String, default: "" },
      servicesEnabled: { type: Boolean, default: true },
      trackingEnabled: { type: Boolean, default: true },
      battery: { type: Number, default: null },
    },
    /** "Tracking unavailable" alert already sent for the current silence. */
    silentAlertedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
currentSchema.index({ businessId: 1, employeeId: 1 }, { unique: true });
currentSchema.index({ businessId: 1, lastSyncAt: -1 });
export const EmployeeLocation = defineModel("EmployeeLocation", currentSchema);

/** Workspace-wide tracking rules (one row per business). */
const settingsSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true, unique: true },
    /** Readings less accurate than this (metres) never move anyone in or out. */
    maxAccuracyMeters: { type: Number, default: 100 },
    /** How far outside the boundary a reading must be to count as an exit (hysteresis band). */
    exitBufferMeters: { type: Number, default: 25 },
    /** Readings in a row needed to confirm a change (1–5). */
    confirmReadings: { type: Number, default: 2 },
    /** How often the phone checks in while nothing moves. */
    heartbeatMinutes: { type: Number, default: 5 },
    /** Phone movement that triggers a new reading. */
    distanceFilterMeters: { type: Number, default: 20 },
    /** Days the trail is kept; 0 keeps only the live position and the events. */
    historyRetentionDays: { type: Number, default: 30 },
    /** Alert when a tracked phone goes quiet this long within working hours (0 = off). */
    trackingLostAfterMinutes: { type: Number, default: 30 },
    /** Readings older than this (hours) are refused: a queue that old is not trusted. */
    maxOfflineHours: { type: Number, default: 72 },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);
export const GeofenceSettings = defineModel("GeofenceSettings", settingsSchema);
