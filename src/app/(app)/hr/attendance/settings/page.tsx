import SettingsFormView from "@/components/settings/SettingsFormView";

/** Attendance Settings: Basic, Regularization and Shift rounding in one tabbed screen (one settings section HR edits). */
export default function AttendanceSettingsPage() {
  return <SettingsFormView sectionKey="attendance-regularization" />;
}
