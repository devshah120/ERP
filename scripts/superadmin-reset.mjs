/**
 * Recovery for the platform console's owner account, run on the server.
 *
 * Usage:
 *   node --env-file=.env.local scripts/superadmin-reset.mjs
 *
 * - The Platform Owner (SUPERADMIN_EMAIL) goes back to the server's password
 *   (SUPERADMIN_PASSWORD_HASH): the password set in the console is cleared.
 * - Their two-step verification is removed; they can set it up again.
 * - Their lockout is cleared, every console session of theirs is ended.
 * - The console's IP allowlist is emptied, in case it locked everyone out.
 * - The reset is written to the administrative log.
 */
import { MongoClient } from "mongodb";

const email = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
if (!process.env.MONGODB_URI) {
  console.error("MONGODB_URI is not set — run with --env-file=.env.local");
  process.exit(1);
}
if (!email) {
  console.error("SUPERADMIN_EMAIL is not set: the owner account is the one named there.");
  process.exit(1);
}

const client = new MongoClient(process.env.MONGODB_URI);
try {
  await client.connect();
  const db = client.db();
  const now = new Date();
  const admin = await db.collection("platformadmins").findOne({ email });
  if (!admin) {
    console.log(`No console account for ${email} yet: sign in with the server password and it is created.`);
  } else {
    await db.collection("platformadmins").updateOne(
      { _id: admin._id },
      {
        $set: {
          isOwner: true,
          roleKey: "PLATFORM_OWNER",
          status: "ACTIVE",
          passwordHash: null,
          mustChangePassword: false,
          mfaEnabled: false,
          mfaSecretEnc: null,
          mfaPendingEnc: null,
          mfaRecoveryHashes: [],
          mfaLastStep: null,
          failedLoginAttempts: 0,
          lockedUntil: null,
          updatedAt: now,
        },
      }
    );
    const ended = await db
      .collection("platformsessions")
      .updateMany({ adminId: admin._id, revokedAt: null }, { $set: { revokedAt: now, revokedReason: "OWNER_RESET" } });
    console.log(`Owner ${email} reset: server password applies, two-step verification removed, ${ended.modifiedCount} session(s) ended.`);
  }
  const policy = await db.collection("platformsettings").updateOne({ key: "security" }, { $set: { "value.ipAllowlist": [], updatedAt: now } });
  if (policy.modifiedCount) console.log("IP allowlist emptied.");
  await db.collection("platformauditlogs").insertOne({
    actorId: null,
    actorEmail: "server-script",
    actorRole: "",
    action: "admin.owner-recovered",
    targetType: "PlatformAdmin",
    targetId: admin ? String(admin._id) : null,
    targetLabel: email,
    businessId: null,
    success: true,
    message: "scripts/superadmin-reset.mjs",
    createdAt: now,
  });
} finally {
  await client.close();
}
