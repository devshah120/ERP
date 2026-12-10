import SettingsFormView from "@/components/settings/SettingsFormView";

/** Salary Heads → the built-in heads: payslip names and PF / ESI treatment (see src/lib/settings/definitions.ts). */
export default function Page() {
  return <SettingsFormView sectionKey="hr-built-in-heads" />;
}
