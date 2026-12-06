import { redirect } from "next/navigation";

/** The regularization policy is now the Regularization tab of Attendance Settings; old links and bookmarks land there. */
export default function AttendanceRegularizationRedirect() {
  redirect("/hr/attendance/settings");
}
