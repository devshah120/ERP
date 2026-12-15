/**
 * Payroll can now be run department by department, so a month may have several
 * live payroll runs. Drops the old unique index that allowed one live run per
 * month; each employee is kept to one live payslip a month by the payslip index
 * "one_live_payslip_per_month" (created by the app). Safe to run again.
 */
import { MongoClient } from "mongodb";

if (!process.env.MONGODB_URI) {
  console.error("MONGODB_URI is not set");
  process.exit(1);
}

const OLD_INDEX = "businessId_1_year_1_month_1";
const client = new MongoClient(process.env.MONGODB_URI);
try {
  await client.connect();
  const runs = client.db().collection("payrollruns");
  const indexes = await runs.indexes().catch((err) => {
    // The collection doesn't exist yet: nothing to drop.
    if (err?.codeName === "NamespaceNotFound") return [];
    throw err;
  });
  if (indexes.some((i) => i.name === OLD_INDEX)) {
    await runs.dropIndex(OLD_INDEX);
    console.log(`Dropped payrollruns.${OLD_INDEX}`);
  } else {
    console.log(`payrollruns.${OLD_INDEX} not found: nothing to do`);
  }
} finally {
  await client.close();
}
