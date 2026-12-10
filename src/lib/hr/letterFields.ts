/*
 * HR letters: the kinds of letter, the fields a template can print and the
 * images it can carry. Client-safe (no model imports): the template designer
 * lists the same fields the server fills in (src/lib/hr/letters.ts).
 *
 * A field sits in a template as {{Key}}, e.g. "Dear {{Initial}} {{EmployeeName}}".
 */

export const LETTER_TYPES = [
  "OFFER",
  "APPOINTMENT",
  "CONFIRMATION",
  "PROBATION_EXTENSION",
  "INCREMENT",
  "PROMOTION",
  "TRANSFER",
  "SALARY_CERTIFICATE",
  "EMPLOYMENT_CERTIFICATE",
  "WARNING",
  "SHOW_CAUSE",
  "EXPERIENCE",
  "RELIEVING",
  "OTHER",
] as const;
export type LetterType = (typeof LETTER_TYPES)[number];

export const LETTER_TYPE_LABELS: Record<LetterType, string> = {
  OFFER: "Offer letter",
  APPOINTMENT: "Appointment letter",
  CONFIRMATION: "Confirmation letter",
  PROBATION_EXTENSION: "Probation extension letter",
  INCREMENT: "Increment letter",
  PROMOTION: "Promotion letter",
  TRANSFER: "Transfer letter",
  SALARY_CERTIFICATE: "Salary certificate",
  EMPLOYMENT_CERTIFICATE: "Employment certificate",
  WARNING: "Warning letter",
  SHOW_CAUSE: "Show cause notice",
  EXPERIENCE: "Experience letter",
  RELIEVING: "Relieving letter",
  OTHER: "Other letter",
};

/**
 * Which date the From / To filter of Letter Generation reads for a kind of
 * letter, and who is offered: people still working, or people leaving or gone.
 * REVISION = the effective date of the employee's job or salary change of that kind.
 */
export type LetterDateBasis = "JOINING" | "CONFIRMATION" | "PROBATION_END" | "REVISION" | "EXIT";

export const LETTER_TYPE_RULES: Record<LetterType, { date: LetterDateBasis; people: "WORKING" | "LEAVING" }> = {
  OFFER: { date: "JOINING", people: "WORKING" },
  APPOINTMENT: { date: "JOINING", people: "WORKING" },
  CONFIRMATION: { date: "CONFIRMATION", people: "WORKING" },
  PROBATION_EXTENSION: { date: "PROBATION_END", people: "WORKING" },
  INCREMENT: { date: "REVISION", people: "WORKING" },
  PROMOTION: { date: "REVISION", people: "WORKING" },
  TRANSFER: { date: "REVISION", people: "WORKING" },
  SALARY_CERTIFICATE: { date: "JOINING", people: "WORKING" },
  EMPLOYMENT_CERTIFICATE: { date: "JOINING", people: "WORKING" },
  WARNING: { date: "JOINING", people: "WORKING" },
  SHOW_CAUSE: { date: "JOINING", people: "WORKING" },
  EXPERIENCE: { date: "EXIT", people: "LEAVING" },
  RELIEVING: { date: "EXIT", people: "LEAVING" },
  OTHER: { date: "JOINING", people: "WORKING" },
};

export const LETTER_DATE_BASIS_LABELS: Record<LetterDateBasis, string> = {
  JOINING: "Joining date",
  CONFIRMATION: "Confirmation date",
  PROBATION_END: "Probation end date",
  REVISION: "Change effective date",
  EXIT: "Exit date",
};

/** The pictures a template carries. Header and footer frame every letter; stamp and signature go where their field is. */
export const LETTER_IMAGE_SLOTS = ["header", "stamp", "footer", "signature"] as const;
export type LetterImageSlot = (typeof LETTER_IMAGE_SLOTS)[number];

/** Template field holding the slot's upload stamp (set while an image exists; also versions its URL). */
export const LETTER_IMAGE_FIELD: Record<LetterImageSlot, string> = {
  header: "headerImageAt",
  stamp: "stampImageAt",
  footer: "footerImageAt",
  signature: "signatureImageAt",
};

export const LETTER_IMAGE_LABELS: Record<LetterImageSlot, string> = {
  header: "Header image",
  stamp: "Stamp image",
  footer: "Footer image",
  signature: "Signature image",
};

export interface LetterField {
  key: string;
  label: string;
}

export interface LetterFieldGroup {
  label: string;
  fields: LetterField[];
}

/** Everything a template can print, grouped as the designer's "Emp / Other Details" picker shows it. */
export const LETTER_FIELD_GROUPS: LetterFieldGroup[] = [
  {
    label: "Company",
    fields: [
      { key: "CompanyName", label: "Company Name" },
      { key: "BranchName", label: "Company/Branch Name" },
      { key: "CompanyAddress", label: "Company Address" },
      { key: "CompanyLogo", label: "Company Logo" },
      { key: "CompanyLogo50", label: "Company Logo (50%)" },
      { key: "CompanyLogo75", label: "Company Logo (75%)" },
    ],
  },
  {
    label: "Employee",
    fields: [
      { key: "EmployeeCode", label: "Employee Code" },
      { key: "EmployeeName", label: "Employee Name" },
      { key: "Initial", label: "Initial (Mr./Ms.)" },
      { key: "FirstName", label: "First Name" },
      { key: "FatherOrSpouseName", label: "Father / Spouse Name" },
      { key: "Gender", label: "Gender" },
      { key: "Location", label: "Location" },
      { key: "Department", label: "Department" },
      { key: "Designation", label: "Designation" },
      { key: "Grade", label: "Grade" },
      { key: "EmployeeType", label: "Employee Type" },
      { key: "EmploymentStatus", label: "Employment Status" },
      { key: "ReportingManager", label: "Reporting Manager" },
      { key: "JoiningDate", label: "Joining Date" },
      { key: "BirthDate", label: "Birth Date" },
      { key: "ProbationPeriod", label: "Probation Period" },
      { key: "ProbationEndDate", label: "Probation End Date" },
      { key: "ConfirmationDate", label: "Confirmation Date" },
      { key: "ExitDate", label: "Exit Date" },
      { key: "ExitReason", label: "Exit Reason" },
      { key: "ServicePeriod", label: "Length of Service" },
      { key: "CurrentAddress", label: "Current Address" },
      { key: "PermanentAddress", label: "Permanent Address" },
      { key: "Phone", label: "Mobile" },
      { key: "WorkEmail", label: "Work Email" },
      { key: "PersonalEmail", label: "Personal Email" },
      { key: "PanNumber", label: "PAN" },
      { key: "UanNumber", label: "UAN" },
      { key: "PfNumber", label: "PF Number" },
      { key: "EsiNumber", label: "ESI Number" },
      { key: "BankName", label: "Bank Name" },
      { key: "BankAccountNumber", label: "Bank Account Number" },
      { key: "IfscCode", label: "IFSC" },
    ],
  },
  {
    label: "Salary",
    fields: [
      { key: "Basic", label: "Basic (monthly)" },
      { key: "Hra", label: "HRA (monthly)" },
      { key: "Conveyance", label: "Conveyance (monthly)" },
      { key: "SpecialAllowance", label: "Special Allowance (monthly)" },
      { key: "OtherAllowance", label: "Other Allowance (monthly)" },
      { key: "MonthlyGross", label: "Monthly Gross" },
      { key: "AnnualGross", label: "Annual Gross (CTC)" },
      { key: "MonthlyGrossInWords", label: "Monthly Gross in Words" },
      { key: "AnnualGrossInWords", label: "Annual Gross in Words" },
      { key: "SalaryTable", label: "Salary Break-up Table" },
    ],
  },
  {
    label: "Increment / Promotion / Transfer",
    fields: [
      { key: "RevisionDate", label: "Effective Date of Change" },
      { key: "PreviousGross", label: "Previous Monthly Gross" },
      { key: "RevisedGross", label: "Revised Monthly Gross" },
      { key: "IncrementAmount", label: "Increment Amount (monthly)" },
      { key: "IncrementPercent", label: "Increment %" },
      { key: "PreviousDesignation", label: "Previous Designation" },
      { key: "PreviousDepartment", label: "Previous Department" },
      { key: "PreviousLocation", label: "Previous Location" },
    ],
  },
  {
    label: "Letter",
    fields: [
      { key: "LetterNo", label: "Letter Number" },
      { key: "LetterDate", label: "Letter Date" },
      { key: "Today", label: "Today's Date" },
    ],
  },
  {
    label: "Images",
    fields: [
      { key: "SignatureImage", label: "Signature Image" },
      { key: "StampImage", label: "Stamp Image" },
    ],
  },
];

export const LETTER_FIELD_KEYS: ReadonlySet<string> = new Set(LETTER_FIELD_GROUPS.flatMap((g) => g.fields.map((f) => f.key)));

/** How a field is written in a template. */
export const letterToken = (key: string) => `{{${key}}}`;
