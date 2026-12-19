import type { ResourceUi, FieldConfig } from "./types";
import { BUILT_IN_HEADS, COMPONENT_LABELS, CALC_TYPE_LABELS } from "@/lib/hr/salaryStructureMath";
import { LETTER_TYPE_LABELS, LETTER_IMAGE_SLOTS, LETTER_IMAGE_FIELD, LETTER_IMAGE_LABELS } from "@/lib/hr/letterFields";

/** Screens for the HRMS masters in src/lib/resources/hrRegistry.ts. */

const STATUS_OPTIONS = [
  { value: "ACTIVE", label: "Active" },
  { value: "INACTIVE", label: "Inactive" },
];
const statusField: FieldConfig = { name: "status", label: "Record status", type: "select", options: STATUS_OPTIONS, defaultValue: "ACTIVE" };
const statusColumn = { key: "status", label: "Status", type: "badge" as const };

const EMPLOYEE_REF = { resource: "hr-employees", labelField: "name" };
const DEPARTMENT_REF = { resource: "hr-departments", labelField: "name" };
const DESIGNATION_REF = { resource: "hr-designations", labelField: "name" };
const GRADE_REF = { resource: "hr-grades", labelField: "name" };
const LEAVE_GROUP_REF = { resource: "hr-leave-groups", labelField: "name" };
const LEAVE_TYPE_REF = { resource: "hr-leave-types", labelField: "name" };

function opts(labels: Record<string, string>) {
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}

export const WEEKDAY_LABELS: Record<string, string> = {
  SUNDAY: "Sunday",
  MONDAY: "Monday",
  TUESDAY: "Tuesday",
  WEDNESDAY: "Wednesday",
  THURSDAY: "Thursday",
  FRIDAY: "Friday",
  SATURDAY: "Saturday",
};
export const EMPLOYMENT_TYPE_LABELS: Record<string, string> = {
  FULL_TIME: "Full time",
  PART_TIME: "Part time",
  CONTRACT: "Contract",
  INTERN: "Intern",
  CONSULTANT: "Consultant",
};
export const EMPLOYMENT_STATUS_LABELS: Record<string, string> = {
  PROBATION: "On probation",
  CONFIRMED: "Confirmed",
  ON_NOTICE: "Serving notice",
  RESIGNED: "Resigned",
  TERMINATED: "Terminated",
  RETIRED: "Retired",
};
const GENDER_LABELS = { MALE: "Male", FEMALE: "Female", OTHER: "Other" };
const MARITAL_LABELS = { SINGLE: "Single", MARRIED: "Married", DIVORCED: "Divorced", WIDOWED: "Widowed" };
const PAY_MODE_LABELS = { BANK: "Bank transfer", CASH: "Cash", CHEQUE: "Cheque" };
const HOLIDAY_TYPE_LABELS = { PUBLIC: "Public holiday", OPTIONAL: "Optional / restricted", COMPANY: "Company holiday" };
export const CANDIDATE_STAGE_LABELS: Record<string, string> = {
  APPLIED: "Applied",
  SCREENING: "Screening",
  INTERVIEW: "Interview",
  OFFERED: "Offered",
  HIRED: "Hired",
  REJECTED: "Rejected",
  WITHDRAWN: "Withdrawn",
};
const OPENING_STATUS_LABELS = { OPEN: "Open", ON_HOLD: "On hold", CLOSED: "Closed" };
const CONDITION_LABELS = { NEW: "New", GOOD: "Good", FAIR: "Fair", DAMAGED: "Damaged" };
const APPRAISAL_STAGE_LABELS = { DRAFT: "Draft", SELF_REVIEW: "Self review", MANAGER_REVIEW: "Manager review", COMPLETED: "Completed" };

function master(key: string, title: string, singular: string, ui: Omit<ResourceUi, "key" | "title" | "singular" | "apiPath" | "basePath">): ResourceUi {
  return { key, title, singular, apiPath: `/api/masters/${key}`, basePath: `/${key}`, ...ui };
}

const departments = master("hr-departments", "Departments", "Department", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Department", filterParam: "name", sortField: "name" },
    { key: "headEmployeeId", label: "Head", type: "reference", reference: EMPLOYEE_REF },
    { key: "costCenter", label: "Cost centre" },
    statusColumn,
  ],
  sections: [
    {
      label: "Department",
      fields: [
        { name: "name", label: "Department name", type: "text", required: true, placeholder: "Human Resources" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        { name: "headEmployeeId", label: "Department head", type: "reference", reference: EMPLOYEE_REF, hint: "Optional" },
        { name: "costCenter", label: "Cost centre", type: "text", hint: "Optional" },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const designations = master("hr-designations", "Designations", "Designation", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Designation", filterParam: "name", sortField: "name" },
    statusColumn,
  ],
  sections: [
    {
      label: "Designation",
      fields: [
        { name: "name", label: "Designation", type: "text", required: true, placeholder: "Senior Executive" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const grades = master("hr-grades", "Grades", "Grade", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Grade", filterParam: "name", sortField: "name" },
    statusColumn,
  ],
  sections: [
    {
      label: "Grade",
      description: "Its leave group is chosen on Assign Leave Group to Grade.",
      fields: [
        { name: "code", label: "Code", type: "text", required: true, placeholder: "L4" },
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Executive" },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const shifts = master("hr-shifts", "Shifts", "Shift", {
  columns: [
    { key: "name", label: "Shift", filterParam: "name", sortField: "name" },
    { key: "startTime", label: "Starts", sortField: "startTime" },
    { key: "endTime", label: "Ends" },
    { key: "fullDayHours", label: "Full day (h)", type: "number" },
    { key: "graceMinutes", label: "Grace (min)", type: "number" },
    { key: "weeklyOff1", label: "Weekly off", type: "label", labels: WEEKDAY_LABELS },
    { key: "weeklyOff2", label: "2nd weekly off", type: "label", labels: WEEKDAY_LABELS },
    { key: "isDefault", label: "Default", type: "yesno" },
    statusColumn,
  ],
  sections: [
    {
      label: "Timing",
      fields: [
        { name: "name", label: "Shift name", type: "text", required: true, placeholder: "General Shift" },
        { name: "startTime", label: "Start time", type: "text", required: true, defaultValue: "09:30", placeholder: "09:30", hint: "24-hour HH:mm" },
        { name: "endTime", label: "End time", type: "text", required: true, defaultValue: "18:30", placeholder: "18:30", hint: "24-hour HH:mm" },
        { name: "graceMinutes", label: "Late grace (minutes)", type: "number", defaultValue: 15 },
        { name: "fullDayHours", label: "Hours for a full day", type: "number", hint: "Start to end time", compute: "shiftFullDayHours" },
        {
          name: "halfDayHours",
          label: "Hours for a half day",
          type: "number",
          hint: "Half a full day; less than this is absent",
          compute: "shiftHalfDayHours",
        },
      ],
    },
    {
      label: "Weekly offs",
      fields: [
        { name: "weeklyOff1", label: "Weekly off", type: "select", defaultValue: "SUNDAY", options: [{ value: "", label: "None" }, ...opts(WEEKDAY_LABELS)], sendBlank: true },
        { name: "weeklyOff2", label: "Second weekly off", type: "select", defaultValue: "", options: [{ value: "", label: "None" }, ...opts(WEEKDAY_LABELS)], sendBlank: true },
        { name: "isDefault", label: "Default shift for employees without one", type: "checkbox" },
        statusField,
        { name: "notes", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const HOLIDAY_CALENDAR_REF = { resource: "hr-holiday-calendars", labelField: "name" };
const OT_SETTING_REF = { resource: "hr-ot-settings", labelField: "name" };
const OT_MATRIX_REF = { resource: "hr-ot-matrices", labelField: "name" };

const holidays = master("hr-holidays", "Holidays", "Holiday", {
  columns: [
    { key: "date", label: "Date", type: "date", sortField: "date" },
    { key: "name", label: "Holiday", filterParam: "name", sortField: "name" },
    { key: "holidayType", label: "Type", type: "label", labels: HOLIDAY_TYPE_LABELS },
    { key: "calendarId", label: "Calendar", type: "reference", reference: HOLIDAY_CALENDAR_REF },
    { key: "description", label: "Description" },
    statusColumn,
  ],
  sections: [
    {
      label: "Holiday",
      fields: [
        { name: "name", label: "Holiday", type: "text", required: true, placeholder: "Diwali" },
        { name: "date", label: "Date", type: "date", required: true },
        { name: "holidayType", label: "Type", type: "select", defaultValue: "PUBLIC", options: opts(HOLIDAY_TYPE_LABELS) },
        { name: "calendarId", label: "Holiday calendar", type: "reference", reference: HOLIDAY_CALENDAR_REF, hint: "Blank = every employee gets it", sendBlank: true },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const holidayCalendars = master("hr-holiday-calendars", "Holiday Calendars", "Holiday calendar", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Calendar", filterParam: "name", sortField: "name" },
    { key: "isDefault", label: "Default", type: "yesno" },
    { key: "description", label: "Description" },
    statusColumn,
  ],
  sections: [
    {
      label: "Calendar",
      description: "Add its holidays under Holidays (choose this calendar on each), then assign employees on Assign Holiday Calendar.",
      fields: [
        { name: "name", label: "Calendar name", type: "text", required: true, placeholder: "Gujarat 2026" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        { name: "isDefault", label: "Default calendar for employees who have none", type: "checkbox", fullWidth: true },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const leaveTypes = master("hr-leave-types", "Leave Types", "Leave type", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Leave type", filterParam: "name", sortField: "name" },
    { key: "isPaid", label: "Paid", type: "yesno" },
    { key: "carryForward", label: "Carry forward", type: "yesno" },
    { key: "encashable", label: "Encashable", type: "yesno" },
    statusColumn,
  ],
  sections: [
    {
      label: "Policy",
      description: "The days granted each year are set per leave group (Leave Groups), and a grade gets them once its group is assigned on Assign Leave Group to Grade.",
      fields: [
        { name: "code", label: "Code", type: "text", required: true, placeholder: "CL" },
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Casual Leave" },
        { name: "maxCarryForward", label: "Most days carried to next year (0 = no limit)", type: "number", defaultValue: 0, showWhen: { field: "carryForward", values: ["true"] } },
        { name: "isPaid", label: "Paid leave (unpaid leave is deducted from salary)", type: "checkbox", defaultValue: true },
        { name: "allowHalfDay", label: "Can be taken as a half day", type: "checkbox", defaultValue: true },
        { name: "carryForward", label: "Unused days carry forward", type: "checkbox" },
        { name: "prorateForJoiners", label: "Pro-rate for employees who join during the year", type: "checkbox", defaultValue: true },
        { name: "encashable", label: "Can be encashed", type: "checkbox" },
        { name: "allowNegative", label: "Allow taking more than the balance", type: "checkbox" },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const leaveGroups = master("hr-leave-groups", "Leave Groups", "Leave group", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Leave group", filterParam: "name", sortField: "name" },
    { key: "leaveTypes", label: "Leave types", type: "count" },
    { key: "description", label: "Description" },
    statusColumn,
  ],
  sections: [
    {
      label: "Group",
      fields: [
        { name: "name", label: "Group name", type: "text", required: true, placeholder: "Staff" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
    {
      label: "Leave types in this group",
      description: "Days a year each leave type grants to grades assigned to this group. A leave type left out grants them none.",
      fields: [
        {
          name: "leaveTypes",
          label: "Leave types",
          type: "lines",
          addLabel: "Add leave type",
          columns: [
            { name: "leaveTypeId", label: "Leave type", type: "reference", reference: LEAVE_TYPE_REF, required: true },
            { name: "annualQuota", label: "Days per year", type: "number", width: "10rem", defaultValue: 0 },
          ],
        },
      ],
    },
  ],
});

const gradeLeaveGroups = master("hr-grade-leave-groups", "Assign Leave Group to Grade", "Leave group assignment", {
  columns: [
    { key: "leaveGroupId", label: "Leave group", type: "reference", reference: LEAVE_GROUP_REF, filterParam: "leaveGroup" },
    { key: "gradeId", label: "Grade", type: "reference", reference: GRADE_REF, filterParam: "grade" },
    statusColumn,
  ],
  sections: [
    {
      label: "Assignment",
      description: "Employees of this grade get the days set in the leave group. A grade can follow one leave group.",
      fields: [
        { name: "leaveGroupId", label: "Leave group", type: "reference", reference: LEAVE_GROUP_REF, required: true },
        { name: "gradeId", label: "Grade", type: "reference", reference: GRADE_REF, required: true },
        statusField,
        { name: "notes", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const attendanceReasons = master("hr-attendance-reasons", "Attendance Reg. Reasons", "Reason", {
  columns: [
    { key: "name", label: "Reason", filterParam: "name", sortField: "name" },
    { key: "reasonType", label: "Reason type", type: "label", labels: { SYSTEM: "System Defined", USER: "User Defined" }, sortField: "reasonType" },
    statusColumn,
  ],
  sections: [
    {
      label: "Reason",
      description: "Employees pick one of these when they ask for an attendance correction.",
      fields: [
        { name: "name", label: "Reason", type: "text", required: true, placeholder: "Forgot to Punch" },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const otSettings = master("hr-ot-settings", "OT Settings", "OT setting", {
  columns: [
    { key: "name", label: "OT setting", filterParam: "name", sortField: "name" },
    { key: "rateMultiplier", label: "Pay rate (× hourly)" },
    { key: "minMinutes", label: "Minimum (min)", type: "number" },
    { key: "weeklyOffAsOt", label: "Weekly offs", type: "yesno" },
    { key: "holidayAsOt", label: "Holidays", type: "yesno" },
    statusColumn,
  ],
  sections: [
    {
      label: "OT setting",
      description: "Pick one of these on an employee marked OT applicable.",
      fields: [
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Standard OT" },
        { name: "rateMultiplier", label: "Pay rate (× hourly rate)", type: "text", required: true, defaultValue: "2", hint: "1.5 = time and a half, 2 = double" },
        { name: "minMinutes", label: "Minimum time for OT to count (minutes)", type: "number", defaultValue: 0, hint: "A day's overtime counts only when it reaches this; then all of it counts" },
        { name: "weeklyOffAsOt", label: "Consider working on weekly offs as OT", type: "checkbox", fullWidth: true },
        { name: "holidayAsOt", label: "Consider working on holidays as OT", type: "checkbox", fullWidth: true },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const OT_MATRIX_PERIOD_LABELS = { DAY: "Each day's overtime (days added up)", MONTH: "The month's total overtime" };

const otMatrices = master("hr-ot-matrices", "OT Day Matrix", "OT day matrix", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Matrix", filterParam: "name", sortField: "name" },
    { key: "period", label: "Slabs read on", type: "label", labels: OT_MATRIX_PERIOD_LABELS },
    { key: "slabs", label: "Slabs", type: "count" },
    { key: "leaveTypeId", label: "Credited to", type: "reference", reference: { resource: "hr-leave-types", labelField: "name" } },
    statusColumn,
  ],
  sections: [
    {
      label: "Matrix",
      description: "Turns a day's overtime hours into OT days. Pick it on an employee marked OT applicable.",
      fields: [
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Standard OT days" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        {
          name: "leaveTypeId",
          label: "Credit OT days to leave type",
          type: "reference",
          reference: { resource: "hr-leave-types", labelField: "name" },
          hint: "For employees whose OT is applicable as Leave, e.g. Comp Off. Not used for OT paid as overtime",
          sendBlank: true,
        },
        statusField,
      ],
    },
    {
      label: "Slabs",
      description:
        "The highest slab the overtime reaches gives the OT days; less than the lowest slab gives none. Each day: every day's overtime is read on its own (e.g. 4 hours → 0.5 day, 8 hours → 1 day) and the month's OT days are the days added up. Month's total: the month's overtime is read once (e.g. 20 hours → 4 days).",
      fields: [
        {
          name: "period",
          label: "Slabs are read on",
          type: "select",
          defaultValue: "DAY",
          options: [
            { value: "DAY", label: OT_MATRIX_PERIOD_LABELS.DAY },
            { value: "MONTH", label: OT_MATRIX_PERIOD_LABELS.MONTH },
          ],
        },
        {
          name: "slabs",
          label: "Slabs",
          type: "lines",
          addLabel: "Add slab",
          defaultValue: [
            { minHours: 4, otDays: 0.5 },
            { minHours: 8, otDays: 1 },
          ],
          columns: [
            { name: "minHours", label: "Overtime at least (hours)", type: "number", required: true },
            { name: "otDays", label: "OT days", type: "number", required: true },
          ],
        },
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const announcements = master("hr-announcements", "Announcements", "Announcement", {
  titleField: "title",
  columns: [
    { key: "title", label: "Title", filterParam: "title", sortField: "title" },
    { key: "publishDate", label: "Published", type: "date", sortField: "publishDate" },
    { key: "expiryDate", label: "Until", type: "date" },
    { key: "pinned", label: "Pinned", type: "yesno" },
    statusColumn,
  ],
  sections: [
    {
      label: "Announcement",
      fields: [
        { name: "title", label: "Title", type: "text", required: true, fullWidth: true, placeholder: "Office closed on Friday" },
        { name: "publishDate", label: "Publish on", type: "date", required: true },
        { name: "expiryDate", label: "Show until", type: "date", hint: "Optional" },
        { name: "pinned", label: "Pin to the top", type: "checkbox" },
        statusField,
        { name: "message", label: "Message", type: "textarea", required: true, fullWidth: true },
      ],
    },
  ],
});

const employees = master("hr-employees", "Employee Records", "Employee", {
  help: "hr-employees",
  salarySplit: true,
  // New employees start with the PF / ESI / PT ticks chosen in Payroll Settings.
  settingsDefaults: {
    section: "hr-payroll-settings",
    map: { pfApplicable: "defaultPfApplicable", esiApplicable: "defaultEsiApplicable", ptApplicable: "defaultPtApplicable" },
  },
  columns: [
    { key: "employeeCode", label: "Emp. code", filterParam: "employeeCode", sortField: "employeeCode" },
    { key: "name", label: "Name", filterParam: "name", sortField: "name" },
    { key: "departmentId", label: "Department", type: "reference", reference: DEPARTMENT_REF },
    { key: "designationId", label: "Designation", type: "reference", reference: DESIGNATION_REF },
    { key: "gradeId", label: "Grade", type: "reference", reference: GRADE_REF },
    { key: "phone", label: "Phone", filterParam: "phone" },
    { key: "dateOfJoining", label: "Joined", type: "date", sortField: "dateOfJoining" },
    { key: "employmentType", label: "Type", type: "label", labels: EMPLOYMENT_TYPE_LABELS },
    { key: "employmentStatus", label: "Employment", type: "label", labels: EMPLOYMENT_STATUS_LABELS, sortField: "employmentStatus" },
    { key: "basic", label: "Basic", type: "money" },
    statusColumn,
  ],
  sections: [
    {
      label: "Personal details",
      fields: [
        {
          name: "photo",
          label: "Photo",
          type: "image",
          image: { url: "/api/hr/employees/:id/photo", versionField: "photoUpdatedAt", fallbackFrom: "name" },
          fullWidth: true,
        },
        { name: "name", label: "Full name", type: "text", required: true, placeholder: "Asha Rao" },
        { name: "employeeCode", label: "Employee code", type: "text", hint: "Leave blank to number automatically" },
        { name: "gender", label: "Gender", type: "select", defaultValue: "", options: [{ value: "", label: "—" }, ...opts(GENDER_LABELS)] },
        { name: "dateOfBirth", label: "Date of birth", type: "date" },
        { name: "maritalStatus", label: "Marital status", type: "select", defaultValue: "", options: [{ value: "", label: "—" }, ...opts(MARITAL_LABELS)] },
        { name: "bloodGroup", label: "Blood group", type: "text", placeholder: "B+" },
        { name: "fatherOrSpouseName", label: "Father's / spouse's name", type: "text", hint: "Needed for PF forms" },
      ],
    },
    {
      label: "Contact",
      fields: [
        { name: "phone", label: "Mobile number", type: "tel", required: true },
        { name: "workEmail", label: "Work email", type: "email" },
        { name: "personalEmail", label: "Personal email", type: "email" },
        { name: "emergencyContactName", label: "Emergency contact", type: "text" },
        { name: "emergencyContactPhone", label: "Emergency phone", type: "tel" },
        { name: "currentAddress", label: "Current address", type: "textarea", fullWidth: true },
        { name: "permanentAddress", label: "Permanent address", type: "textarea", fullWidth: true },
      ],
    },
    {
      label: "Job",
      fields: [
        { name: "dateOfJoining", label: "Date of joining", type: "date", required: true },
        { name: "departmentId", label: "Department", type: "reference", reference: DEPARTMENT_REF, required: true },
        { name: "designationId", label: "Designation", type: "reference", reference: DESIGNATION_REF, required: true },
        { name: "gradeId", label: "Grade", type: "reference", reference: GRADE_REF, hint: "Sets leave days through its leave group", required: true },
        { name: "reportingManagerId", label: "Reports to", type: "reference", reference: EMPLOYEE_REF, hint: "Optional. Leave blank for the first employees, e.g. the owner" },
        { name: "shiftId", label: "Shift", type: "reference", reference: { resource: "hr-shifts", labelField: "name" }, required: true },
        { name: "holidayCalendarId", label: "Holiday calendar", type: "reference", reference: HOLIDAY_CALENDAR_REF, sendBlank: true, hint: "Optional. Blank uses the default calendar" },
        { name: "workLocation", label: "Work location", type: "text", required: true },
        { name: "employmentType", label: "Employment type", type: "select", defaultValue: "FULL_TIME", options: opts(EMPLOYMENT_TYPE_LABELS), required: true },
        { name: "employmentStatus", label: "Employment status", type: "select", defaultValue: "PROBATION", options: opts(EMPLOYMENT_STATUS_LABELS), required: true },
        { name: "probationEndDate", label: "Probation ends", type: "date" },
        { name: "confirmationDate", label: "Confirmed on", type: "date" },
        { name: "dateOfExit", label: "Last working day", type: "date", showWhen: { field: "employmentStatus", values: ["ON_NOTICE", "RESIGNED", "TERMINATED", "RETIRED"] } },
        { name: "exitReason", label: "Exit reason", type: "textarea", fullWidth: true, showWhen: { field: "employmentStatus", values: ["ON_NOTICE", "RESIGNED", "TERMINATED", "RETIRED"] } },
      ],
    },
    {
      label: "Previous experience",
      description: "Jobs held before joining, latest first. Leave empty for a fresher.",
      fields: [
        {
          name: "previousExperience",
          label: "Previous experience",
          type: "lines",
          addLabel: "Add experience",
          defaultValue: [],
          columns: [
            { name: "company", label: "Company", type: "text", required: true, placeholder: "Acme Textiles" },
            { name: "designation", label: "Designation", type: "text", placeholder: "Accountant" },
            { name: "fromDate", label: "From", type: "date", width: "10rem" },
            { name: "toDate", label: "To", type: "date", width: "10rem" },
            { name: "reasonForLeaving", label: "Reason for leaving", type: "text" },
          ],
        },
      ],
    },
    {
      label: "Qualification",
      description: "Degrees, diplomas and certificates, highest first.",
      fields: [
        {
          name: "qualifications",
          label: "Qualification",
          type: "lines",
          addLabel: "Add qualification",
          defaultValue: [],
          columns: [
            { name: "qualification", label: "Qualification", type: "text", required: true, placeholder: "B.Com" },
            { name: "specialization", label: "Specialization", type: "text", placeholder: "Accounting" },
            { name: "institution", label: "University / institute", type: "text" },
            { name: "yearOfPassing", label: "Year", type: "text", placeholder: "2018", width: "6rem" },
            { name: "grade", label: "% / grade", type: "text", placeholder: "72%", width: "7rem" },
          ],
        },
      ],
    },
    {
      label: "Punch card & overtime",
      description: "The number on the employee's punch card, whether overtime is paid or taken as leave and by which rules, and whether they work from home.",
      fields: [
        { name: "punchCardNo", label: "Punch card no", type: "text", hint: "Must be unique" },
        { name: "otApplicable", label: "OT applicable", type: "checkbox" },
        {
          name: "otSettingId",
          label: "Assign OT settings",
          type: "reference",
          reference: OT_SETTING_REF,
          hint: "HR Settings → OT Settings",
          required: true,
          showWhen: { field: "otApplicable", values: ["true"] },
        },
        {
          name: "otApplicableAs",
          label: "OT applicable as",
          type: "select",
          defaultValue: "OVERTIME",
          options: [
            { value: "OVERTIME", label: "Overtime (paid with salary)" },
            { value: "LEAVE", label: "Leave (OT days credited as comp-off)" },
          ],
          showWhen: { field: "otApplicable", values: ["true"] },
        },
        {
          name: "otMatrixId",
          label: "OT day matrix",
          type: "reference",
          reference: OT_MATRIX_REF,
          hint: "Turns overtime hours into OT days to credit as leave",
          required: true,
          showWhen: { field: "otApplicableAs", values: ["LEAVE"] },
          // "— none —" is sent, so taking the matrix off an employee clears it.
          sendBlank: true,
        },
        { name: "permanentWfh", label: "Permanent WFH", type: "checkbox" },
      ],
    },
    {
      label: "Other details",
      description: "How salary is paid, and who can be given a bonus, a loan or an advance. An employee is listed on the Loan / Advance screens only while the matching box is ticked.",
      fields: [
        { name: "salaryPaymentMode", label: "Payment mode", type: "select", defaultValue: "BANK", options: opts(PAY_MODE_LABELS), required: true },
        { name: "bankName", label: "Bank", type: "text", showWhen: { field: "salaryPaymentMode", values: ["BANK"] } },
        { name: "bankAccountNumber", label: "Account number", type: "text", showWhen: { field: "salaryPaymentMode", values: ["BANK"] } },
        { name: "ifscCode", label: "IFSC", type: "text", placeholder: "HDFC0001234", showWhen: { field: "salaryPaymentMode", values: ["BANK"] } },
        { name: "crnNumber", label: "CRN number", type: "text", hint: "Bank's corporate reference number" },
        { name: "bonusApplicable", label: "Bonus applicable", type: "checkbox" },
        { name: "loanApplicable", label: "Loan applicable", type: "checkbox", hint: "Lists the employee under Loans" },
        { name: "advanceApplicable", label: "Advance applicable", type: "checkbox", hint: "Lists the employee under Advances" },
      ],
    },
    {
      label: "Salary structure (monthly)",
      description: "Choose a salary structure and type the salary amount: the earnings split as you type, and the deductions and net payable follow the PF, ESI, PT and TDS settings below.",
      fields: [
        {
          name: "salaryStructureId",
          label: "Salary structure",
          type: "reference",
          reference: { resource: "hr-salary-structures", labelField: "name" },
          hint: "HR Settings → Salary Structures",
          required: true,
        },
        { name: "salaryAmount", label: "Salary amount (gross)", type: "money", defaultValue: "", hint: "Monthly or annual, as set in Payroll Settings", required: true },
        { name: "basic", label: "Basic", type: "money", defaultValue: "0", hint: "PF is worked out on basic" },
        { name: "hra", label: "House rent allowance", type: "money", defaultValue: "0" },
        { name: "conveyance", label: "Conveyance", type: "money", defaultValue: "0" },
        { name: "specialAllowance", label: "Special allowance", type: "money", defaultValue: "0" },
        { name: "otherAllowance", label: "Other allowance", type: "money", defaultValue: "0" },
        {
          name: "extraHeads",
          label: "Additional heads",
          type: "lines",
          addLabel: "Add head",
          defaultValue: [],
          hint: "Heads added under HR Settings → Salary Heads; the structure fills them",
          columns: [
            { name: "code", label: "Head", type: "reference", required: true, reference: { resource: "hr-salary-heads", labelField: "name", valueField: "code" } },
            { name: "amount", label: "Amount per month (₹)", type: "money", width: "12rem" },
          ],
        },
        { name: "monthlyTds", label: "TDS per month", type: "money", defaultValue: "0", hint: "Income tax to deduct each month" },
        { name: "pfApplicable", label: "Deduct Provident Fund (rates in HR Settings → PF Settings)", type: "checkbox", defaultValue: true },
        { name: "epsApplicable", label: "Pension (EPS) member", type: "checkbox", defaultValue: true, hint: "Untick if not in the pension scheme: the PF return then puts the employer's whole share in EPF", showWhen: { field: "pfApplicable", values: ["true"] } },
        { name: "esiApplicable", label: "Deduct ESI (rates and gross limit in HR Settings → ESIC Settings)", type: "checkbox" },
        { name: "ptApplicable", label: "Deduct Professional Tax", type: "checkbox", defaultValue: true },
        {
          name: "professionalTax",
          label: "Professional tax per month",
          type: "money",
          defaultValue: "200",
          hint: "Used only while no PT slabs are set up; slabs decide PT once they exist",
          showWhen: { field: "ptApplicable", values: ["true"] },
        },
      ],
    },
    {
      label: "Statutory",
      fields: [
        { name: "panNumber", label: "PAN", type: "text", placeholder: "ABCDE1234F" },
        { name: "aadhaarNumber", label: "Aadhaar", type: "text", placeholder: "12 digits" },
        { name: "uanNumber", label: "UAN", type: "text", placeholder: "12 digits" },
        { name: "pfNumber", label: "PF account no.", type: "text" },
        { name: "esiNumber", label: "ESI IP number", type: "text" },
        statusField,
        { name: "notes", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
    {
      label: "Nominee",
      description: "The person the PF and pension amounts go to. Printed on PF Form 2 and the ESIC employee register.",
      fields: [
        { name: "nomineeName", label: "Nominee name", type: "text" },
        { name: "nomineeRelation", label: "Relationship", type: "text", placeholder: "Wife, son, mother…" },
        { name: "nomineeDateOfBirth", label: "Nominee's date of birth", type: "date" },
        { name: "nomineeShare", label: "Share (%)", type: "number", defaultValue: 100 },
        { name: "nomineeAddress", label: "Nominee's address", type: "textarea", fullWidth: true },
      ],
    },
    {
      label: "Login",
      description: "Optional. Link a person from Team Members; they sign in with their own login and role.",
      permissions: ["users.view", "users.edit"],
      fields: [
        {
          name: "userId",
          label: "Existing user",
          type: "reference",
          reference: { resource: "users", labelField: "name", url: "/api/admin/users", detailField: "email", searchable: true },
          placeholder: "Search …",
          sendBlank: true,
        },
      ],
    },
  ],
});

const CONTRACTOR_REF = { resource: "hr-contractors", labelField: "name" };
const SHIFT_REF = { resource: "hr-shifts", labelField: "name" };
export const CONTRACT_STATUS_LABELS: Record<string, string> = { ACTIVE: "Active", SUSPENDED: "Suspended", ENDED: "Ended" };
export const SKILL_LABELS: Record<string, string> = { UNSKILLED: "Unskilled", SEMI_SKILLED: "Semi-skilled", SKILLED: "Skilled", HIGHLY_SKILLED: "Highly skilled" };

const contractors = master("hr-contractors", "Contractors", "Contractor", {
  columns: [
    { key: "contractorCode", label: "Code", filterParam: "contractorCode", sortField: "contractorCode" },
    { key: "name", label: "Contractor", filterParam: "name", sortField: "name" },
    { key: "firmName", label: "Firm", filterParam: "firmName", sortField: "firmName" },
    { key: "parentContractorId", label: "Works under", type: "reference", reference: CONTRACTOR_REF, filterParam: "parent" },
    { key: "phone", label: "Phone", filterParam: "phone" },
    { key: "supervisorEmployeeId", label: "Supervisor", type: "reference", reference: EMPLOYEE_REF },
    { key: "contractStartDate", label: "From", type: "date", sortField: "contractStartDate" },
    { key: "contractEndDate", label: "To", type: "date", sortField: "contractEndDate" },
    { key: "contractStatus", label: "Contract", type: "label", labels: CONTRACT_STATUS_LABELS },
    { key: "defaultDailyWage", label: "Day wage", type: "money" },
    { key: "salaryStructureId", label: "Salary structure", type: "reference", reference: { resource: "hr-salary-structures", labelField: "name" } },
    statusColumn,
  ],
  sections: [
    {
      label: "Personal details",
      fields: [
        { name: "name", label: "Contractor name", type: "text", required: true, placeholder: "Ramesh Patel" },
        { name: "contractorCode", label: "Contractor code", type: "text", hint: "Leave blank to number automatically" },
        { name: "firmName", label: "Firm / agency", type: "text", placeholder: "Patel Labour Services" },
        { name: "gender", label: "Gender", type: "select", defaultValue: "", options: [{ value: "", label: "—" }, ...opts(GENDER_LABELS)] },
        { name: "dateOfBirth", label: "Date of birth", type: "date" },
        { name: "fatherOrSpouseName", label: "Father's / spouse's name", type: "text" },
      ],
    },
    {
      label: "Contact",
      fields: [
        { name: "phone", label: "Mobile", type: "tel" },
        { name: "email", label: "Email", type: "email" },
        { name: "emergencyContactName", label: "Emergency contact", type: "text" },
        { name: "emergencyContactPhone", label: "Emergency phone", type: "tel" },
        { name: "currentAddress", label: "Current address", type: "textarea", fullWidth: true },
        { name: "permanentAddress", label: "Permanent address", type: "textarea", fullWidth: true },
      ],
    },
    {
      label: "Contract",
      fields: [
        { name: "parentContractorId", label: "Works under (main contractor)", type: "reference", reference: CONTRACTOR_REF, hint: "Blank if engaged directly", sendBlank: true },
        { name: "supervisorEmployeeId", label: "Our supervisor", type: "reference", reference: EMPLOYEE_REF, sendBlank: true },
        { name: "departmentId", label: "Department", type: "reference", reference: DEPARTMENT_REF, sendBlank: true },
        { name: "shiftId", label: "Shift", type: "reference", reference: SHIFT_REF, hint: "Sets a full day for overtime; blank uses the default shift", sendBlank: true },
        { name: "workLocation", label: "Work location / site", type: "text" },
        { name: "contractStatus", label: "Contract status", type: "select", defaultValue: "ACTIVE", options: opts(CONTRACT_STATUS_LABELS) },
        { name: "contractStartDate", label: "Contract from", type: "date" },
        { name: "contractEndDate", label: "Contract to", type: "date" },
        { name: "labourLicenceNumber", label: "Labour licence no.", type: "text" },
        { name: "licenceValidUpto", label: "Licence valid until", type: "date" },
        { name: "maxWorkers", label: "Workers allowed", type: "number", defaultValue: 0, hint: "0 = no limit" },
      ],
    },
    {
      label: "Wages & overtime",
      description: "Defaults for this contractor's workers. A worker's own day wage or overtime rate overrides them.",
      fields: [
        { name: "defaultDailyWage", label: "Day wage", type: "money", defaultValue: "0" },
        {
          name: "salaryStructureId",
          label: "Salary structure",
          type: "reference",
          reference: { resource: "hr-salary-structures", labelField: "name" },
          hint: "Splits the workers' wages into basic, DA, HRA… on the wage sheet. Blank = not split",
          sendBlank: true,
        },
        {
          name: "overtimeRateType",
          label: "Overtime paid at",
          type: "select",
          defaultValue: "MULTIPLIER",
          options: [
            { value: "MULTIPLIER", label: "A multiple of the hourly wage" },
            { value: "FIXED", label: "A fixed rate per hour" },
          ],
        },
        { name: "overtimeMultiplier", label: "Multiple of hourly wage", type: "number", defaultValue: 2, hint: "2 = double rate", showWhen: { field: "overtimeRateType", values: ["MULTIPLIER"] } },
        { name: "overtimeRatePerHour", label: "Overtime rate per hour", type: "money", defaultValue: "0", showWhen: { field: "overtimeRateType", values: ["FIXED"] } },
        { name: "minOvertimeMinutes", label: "Least overtime paid (minutes)", type: "number", defaultValue: 0, hint: "Shorter overtime in a day is ignored" },
      ],
    },
    {
      label: "Weekly offs, holidays & sandwich rule",
      description: "Whether the workers' weekly offs and holidays are paid, and when a paid one is withheld because the days around it were not worked.",
      fields: [
        { name: "weeklyOffPaid", label: "Pay weekly offs", type: "checkbox", hint: "A day wage for each weekly off of the worker's shift, to workers who worked in the month. Off: only days worked are paid" },
        { name: "holidayPaid", label: "Pay holidays", type: "checkbox", hint: "A day wage for each holiday, to workers who worked in the month" },
        {
          name: "sandwichRule",
          label: "Sandwich rule",
          type: "select",
          defaultValue: "NONE",
          options: [
            { value: "NONE", label: "None: always pay them" },
            { value: "BOTH_SIDES", label: "Not paid when absent on both sides" },
            { value: "EITHER_SIDE", label: "Not paid when absent on either side" },
          ],
          hint: "Absent = not present or half day on the working day just before / after the weekly offs and holidays (an unmarked day counts as absent, as it is unpaid). The day before may be in the previous month; at the end of a month only days within it count",
        },
      ],
    },
    {
      label: "Statutory & bank",
      fields: [
        { name: "panNumber", label: "PAN", type: "text", placeholder: "ABCDE1234F" },
        { name: "aadhaarNumber", label: "Aadhaar", type: "text", placeholder: "12 digits" },
        { name: "gstin", label: "GSTIN", type: "text" },
        { name: "pfCode", label: "PF establishment code", type: "text" },
        { name: "esiCode", label: "ESI code", type: "text" },
        { name: "paymentMode", label: "Paid by", type: "select", defaultValue: "BANK", options: opts(PAY_MODE_LABELS) },
        { name: "bankName", label: "Bank", type: "text", showWhen: { field: "paymentMode", values: ["BANK"] } },
        { name: "bankAccountNumber", label: "Account number", type: "text", showWhen: { field: "paymentMode", values: ["BANK"] } },
        { name: "ifscCode", label: "IFSC", type: "text", placeholder: "HDFC0001234", showWhen: { field: "paymentMode", values: ["BANK"] } },
        statusField,
        { name: "notes", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const contractWorkers = master("hr-contract-workers", "Contract Workers", "Worker", {
  columns: [
    { key: "workerCode", label: "Code", filterParam: "workerCode", sortField: "workerCode" },
    { key: "name", label: "Name", filterParam: "name", sortField: "name" },
    { key: "phone", label: "Mobile", filterParam: "phone" },
    { key: "emergencyPhone", label: "Emergency no." },
    { key: "contractorIds", label: "Contractors", type: "reference", reference: CONTRACTOR_REF, filterParam: "contractor" },
    { key: "skillCategory", label: "Skill", type: "label", labels: SKILL_LABELS },
    { key: "dailyWage", label: "Day wage", type: "money" },
    { key: "dateOfJoining", label: "Joined", type: "date", sortField: "dateOfJoining" },
    statusColumn,
  ],
  sections: [
    {
      label: "Worker",
      fields: [
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Suresh Kumar" },
        { name: "phone", label: "Mobile number", type: "tel", required: true },
        { name: "emergencyPhone", label: "Emergency number", type: "tel" },
        { name: "workerCode", label: "Worker code", type: "text", hint: "Leave blank to number automatically" },
        { name: "contractorIds", label: "Works under", type: "multiReference", reference: CONTRACTOR_REF, required: true, hint: "Tick every contractor this worker works for" },
      ],
    },
    {
      label: "Work & wages",
      description: "Optional. A blank wage or overtime rate uses the contractor's terms.",
      fields: [
        { name: "gender", label: "Gender", type: "select", defaultValue: "", options: [{ value: "", label: "—" }, ...opts(GENDER_LABELS)] },
        { name: "fatherOrSpouseName", label: "Father's / husband's name", type: "text", hint: "Printed in Form 12, the register of adult workers" },
        { name: "dateOfBirth", label: "Date of birth", type: "date" },
        { name: "address", label: "Residential address", type: "textarea", fullWidth: true },
        { name: "aadhaarNumber", label: "Aadhaar", type: "text", placeholder: "12 digits" },
        { name: "skillCategory", label: "Skill category", type: "select", defaultValue: "", options: [{ value: "", label: "—" }, ...opts(SKILL_LABELS)] },
        { name: "dateOfJoining", label: "Date of joining", type: "date" },
        { name: "dateOfExit", label: "Last working day", type: "date" },
        { name: "shiftId", label: "Shift", type: "reference", reference: SHIFT_REF, hint: "Blank uses the contractor's shift", sendBlank: true },
        { name: "dailyWage", label: "Day wage", type: "money", defaultValue: "0", hint: "0 = contractor's day wage" },
        { name: "overtimeRatePerHour", label: "Overtime rate per hour", type: "money", defaultValue: "0", hint: "0 = contractor's overtime terms" },
        statusField,
        { name: "notes", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const jobOpenings = master("hr-job-openings", "Job Openings", "Job opening", {
  titleField: "title",
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "title", label: "Position", filterParam: "title", sortField: "title" },
    { key: "departmentId", label: "Department", type: "reference", reference: DEPARTMENT_REF },
    { key: "positions", label: "Openings", type: "number" },
    { key: "location", label: "Location" },
    { key: "closingDate", label: "Closes", type: "date", sortField: "closingDate" },
    { key: "openingStatus", label: "Hiring", type: "label", labels: OPENING_STATUS_LABELS },
  ],
  sections: [
    {
      label: "Position",
      fields: [
        { name: "title", label: "Job title", type: "text", required: true, placeholder: "Accounts Executive" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        { name: "departmentId", label: "Department", type: "reference", reference: DEPARTMENT_REF },
        { name: "designationId", label: "Designation", type: "reference", reference: DESIGNATION_REF },
        { name: "positions", label: "Number of openings", type: "number", defaultValue: 1 },
        { name: "location", label: "Location", type: "text" },
        { name: "employmentType", label: "Employment type", type: "select", defaultValue: "FULL_TIME", options: opts(EMPLOYMENT_TYPE_LABELS) },
        { name: "experience", label: "Experience", type: "text", placeholder: "2–4 years" },
        { name: "budgetCtc", label: "Budget (annual CTC)", type: "money", defaultValue: "0" },
        { name: "closingDate", label: "Applications close", type: "date" },
        { name: "openingStatus", label: "Hiring status", type: "select", defaultValue: "OPEN", options: opts(OPENING_STATUS_LABELS) },
        { name: "description", label: "Job description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const candidates = master("hr-candidates", "Candidates", "Candidate", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Candidate", filterParam: "name", sortField: "name" },
    { key: "jobOpeningId", label: "Applied for", type: "reference", reference: { resource: "hr-job-openings", labelField: "title" } },
    { key: "phone", label: "Phone" },
    { key: "experienceYears", label: "Exp. (yrs)", type: "number" },
    { key: "interviewDate", label: "Interview", type: "date", sortField: "interviewDate" },
    { key: "stage", label: "Stage", type: "label", labels: CANDIDATE_STAGE_LABELS, sortField: "stage" },
  ],
  sections: [
    {
      label: "Candidate",
      fields: [
        { name: "name", label: "Name", type: "text", required: true },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        { name: "email", label: "Email", type: "email" },
        { name: "phone", label: "Phone", type: "tel" },
        { name: "jobOpeningId", label: "Applied for", type: "reference", reference: { resource: "hr-job-openings", labelField: "title" } },
        { name: "stage", label: "Stage", type: "select", defaultValue: "APPLIED", options: opts(CANDIDATE_STAGE_LABELS) },
        { name: "source", label: "Source", type: "text", placeholder: "Referral, LinkedIn, Naukri…" },
        { name: "interviewDate", label: "Interview date", type: "date" },
      ],
    },
    {
      label: "Background",
      fields: [
        { name: "currentCompany", label: "Current company", type: "text" },
        { name: "experienceYears", label: "Experience (years)", type: "number", defaultValue: 0 },
        { name: "currentCtc", label: "Current CTC", type: "money", defaultValue: "0" },
        { name: "expectedCtc", label: "Expected CTC", type: "money", defaultValue: "0" },
        { name: "noticePeriodDays", label: "Notice period (days)", type: "number", defaultValue: 0 },
        { name: "resumeUrl", label: "Résumé link", type: "text", fullWidth: true },
        { name: "notes", label: "Interview notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

export const ASSET_STATUS_LABELS: Record<string, string> = {
  AVAILABLE: "Available",
  ALLOCATED: "With employee",
  UNDER_REPAIR: "Under repair",
  LOST: "Lost",
  RETIRED: "Retired / written off",
};

const assets = master("hr-assets", "Asset Register", "Asset", {
  columns: [
    { key: "assetTag", label: "Tag", filterParam: "assetTag", sortField: "assetTag" },
    { key: "name", label: "Asset", filterParam: "name", sortField: "name" },
    { key: "category", label: "Category", filterParam: "category", sortField: "category" },
    { key: "serialNumber", label: "Serial no." },
    { key: "assetStatus", label: "Where", type: "label", labels: ASSET_STATUS_LABELS, filterParam: "assetStatus" },
    { key: "employeeId", label: "Held by", type: "reference", reference: EMPLOYEE_REF, filterParam: "holder" },
    { key: "assignedDate", label: "Since", type: "date", sortField: "assignedDate" },
    { key: "condition", label: "Condition", type: "label", labels: CONDITION_LABELS },
    { key: "value", label: "Value", type: "money" },
  ],
  sections: [
    {
      label: "Asset",
      fields: [
        { name: "name", label: "Asset", type: "text", required: true, placeholder: "Dell Latitude 5440" },
        { name: "assetTag", label: "Asset tag", type: "text", hint: "Leave blank to number automatically" },
        { name: "category", label: "Category", type: "text", placeholder: "Laptop" },
        { name: "serialNumber", label: "Serial number", type: "text" },
        { name: "purchaseDate", label: "Purchased on", type: "date" },
        { name: "value", label: "Value", type: "money", defaultValue: "0" },
        { name: "condition", label: "Condition", type: "select", defaultValue: "GOOD", options: opts(CONDITION_LABELS) },
      ],
    },
    {
      label: "Status",
      description: "Give an asset to an employee on Asset Allocation and take it back on Return Assets.",
      fields: [
        {
          name: "assetStatus",
          label: "Where it is",
          type: "select",
          defaultValue: "AVAILABLE",
          options: opts(ASSET_STATUS_LABELS),
          hint: "“With employee” is set by allocation",
        },
        statusField,
        { name: "notes", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const letterImageHints: Record<string, string> = {
  header: "Printed across the top of every letter (letterhead)",
  footer: "Printed across the bottom of every letter",
  stamp: "Printed where the template has {{StampImage}}",
  signature: "Printed where the template has {{SignatureImage}}",
};

const letterTemplates = master("hr-letter-templates", "Letter Templates", "Letter template", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Template", filterParam: "name", sortField: "name" },
    { key: "letterType", label: "Letter type", type: "label", labels: LETTER_TYPE_LABELS, sortField: "letterType" },
    { key: "updatedAt", label: "Last changed", type: "date" },
    statusColumn,
  ],
  sections: [
    {
      label: "Letter template",
      fields: [
        { name: "code", label: "Letter template code", type: "text", required: true, placeholder: "APPT-01" },
        { name: "name", label: "Letter template name", type: "text", required: true, placeholder: "Appointment letter (staff)" },
        { name: "letterType", label: "Letter type", type: "select", required: true, defaultValue: "", options: [{ value: "", label: "-- Select --" }, ...opts(LETTER_TYPE_LABELS)] },
        statusField,
      ],
    },
    {
      label: "Template designer",
      description: "Type the letter as it should read. Insert employee and company details with Emp / Other Details: they are filled in for each employee when letters are generated.",
      fields: [{ name: "body", label: "Template designer", type: "richText", required: true, fullWidth: true, richText: { fields: "letter" } }],
    },
    {
      label: "Attachments",
      description: "JPG or PNG images, up to 2 MB each, saved with the template.",
      fields: LETTER_IMAGE_SLOTS.map(
        (slot): FieldConfig => ({
          name: `${slot}Image`,
          label: LETTER_IMAGE_LABELS[slot],
          type: "image",
          hint: letterImageHints[slot],
          image: { url: `/api/hr/letter-templates/:id/images/${slot}`, versionField: LETTER_IMAGE_FIELD[slot], kind: "picture" },
        })
      ),
    },
  ],
});

const appraisals = master("hr-appraisals", "Appraisals", "Appraisal", {
  titleField: "period",
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "employeeId", label: "Employee", type: "reference", reference: EMPLOYEE_REF },
    { key: "period", label: "Period", filterParam: "period", sortField: "period" },
    { key: "reviewerId", label: "Reviewer", type: "reference", reference: EMPLOYEE_REF },
    { key: "selfRating", label: "Self", type: "number" },
    { key: "managerRating", label: "Manager", type: "number", sortField: "managerRating" },
    { key: "recommendedIncrementPercent", label: "Increment %", type: "number" },
    { key: "stage", label: "Stage", type: "label", labels: APPRAISAL_STAGE_LABELS },
  ],
  sections: [
    {
      label: "Review",
      fields: [
        { name: "employeeId", label: "Employee", type: "reference", reference: EMPLOYEE_REF, required: true },
        { name: "reviewerId", label: "Reviewer", type: "reference", reference: EMPLOYEE_REF },
        { name: "period", label: "Review period", type: "text", required: true, placeholder: "FY 2026-27 H1" },
        { name: "stage", label: "Stage", type: "select", defaultValue: "DRAFT", options: opts(APPRAISAL_STAGE_LABELS) },
        { name: "selfRating", label: "Self rating (0–5)", type: "number", defaultValue: 0 },
        { name: "managerRating", label: "Manager rating (0–5)", type: "number", defaultValue: 0 },
        { name: "recommendedIncrementPercent", label: "Recommended increment %", type: "number", defaultValue: 0 },
        { name: "goals", label: "Goals / KRAs", type: "textarea", fullWidth: true },
        { name: "strengths", label: "Strengths", type: "textarea", fullWidth: true },
        { name: "improvements", label: "Areas to improve", type: "textarea", fullWidth: true },
        { name: "notes", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});


const salaryStructures = master("hr-salary-structures", "Salary Structures", "Salary structure", {
  help: "hr-salary-structures",
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Structure", filterParam: "name", sortField: "name" },
    { key: "lines", label: "Heads", type: "count" },
    { key: "roundingDecimals", label: "Rounding (decimals)", type: "number" },
    statusColumn,
  ],
  sections: [
    {
      label: "Structure",
      fields: [
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Standard Staff" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        {
          name: "roundingDecimals",
          label: "Round heads to",
          type: "select",
          defaultValue: "0",
          options: [
            { value: "0", label: "Whole rupees" },
            { value: "2", label: "Paise (2 decimals)" },
          ],
          hint: "The balance head absorbs the rounding",
        },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true, placeholder: "Office and supervisory staff" },
      ],
    },
    {
      label: "Salary heads",
      description: "One line per head. Exactly one line takes the balance, so the heads always add up to the gross typed on the employee. Use the arrows to set the order the heads are listed in on the employee's salary and payslips. Need another head (DA, Medical…)? Add it under HR Settings → Salary Heads.",
      fields: [
        {
          name: "lines",
          label: "Heads",
          type: "lines",
          addLabel: "Add head",
          reorderable: true,
          defaultValue: [
            { component: "BASIC", calcType: "PERCENT_OF_GROSS", value: 50 },
            { component: "HRA", calcType: "PERCENT_OF_BASIC", value: 40 },
            { component: "CONV", calcType: "FIXED", value: 1600 },
            { component: "SPECIAL", calcType: "BALANCE", value: 0 },
          ],
          columns: [
            {
              name: "component",
              label: "Head",
              type: "reference",
              required: true,
              // The built-in heads, then the ones added under Salary Heads (by code).
              options: opts(COMPONENT_LABELS),
              reference: { resource: "hr-salary-heads", labelField: "name", valueField: "code" },
            },
            { name: "calcType", label: "Worked out as", type: "select", required: true, options: opts(CALC_TYPE_LABELS) },
            { name: "value", label: "Value (% or ₹; 0 for balance)", type: "number", width: "12rem" },
          ],
        },
      ],
    },
  ],
});

const salaryHeads = master("hr-salary-heads", "Salary Heads", "Salary head", {
  help: "hr-salary-heads",
  // Payroll counts basic towards PF wages and every built-in head towards ESI wages (payrollMath.ts).
  fixedRows: BUILT_IN_HEADS.map((code) => ({ code, name: COMPONENT_LABELS[code], pfApplicable: code === "BASIC", esiApplicable: true, status: "ACTIVE" })),
  // Their names and PF / ESI flags are edited on the Built-in Salary Heads settings screen.
  fixedRowsSource: { url: "/api/hr/payroll-setup/built-in-heads", editHref: "/hr/settings/salary-heads", editPermission: "hr-salary-heads.edit" },
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Head", filterParam: "name", sortField: "name" },
    { key: "pfApplicable", label: "In PF wages", type: "yesno" },
    { key: "esiApplicable", label: "In ESI wages", type: "yesno" },
    { key: "sortOrder", label: "Order", type: "number", sortField: "sortOrder" },
    statusColumn,
  ],
  sections: [
    {
      label: "Salary head",
      description:
        "A fixed monthly head on top of Basic, HRA, Conveyance, Special and Other allowance. Add it to a salary structure, and the employee's amount fills in from their gross; payroll pays it like the other heads, less loss-of-pay days.",
      fields: [
        { name: "code", label: "Code", type: "text", required: true, placeholder: "DA", hint: "Shown on payslips; can't change once used" },
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Dearness allowance" },
        { name: "pfApplicable", label: "Counts towards PF wages (with basic, e.g. DA)", type: "checkbox", defaultValue: false },
        { name: "esiApplicable", label: "Counts towards ESI wages", type: "checkbox", defaultValue: true },
        { name: "sortOrder", label: "Order on the payslip", type: "number", defaultValue: 0, hint: "After the built-in heads; lower comes first" },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const ptSlabs = master("hr-pt-slabs", "PT Slabs", "PT slab", {
  help: "hr-pt-slabs",
  titleField: "state",
  columns: [
    { key: "state", label: "State", filterParam: "state", sortField: "state" },
    { key: "minGross", label: "Gross from", type: "money", sortField: "minGross" },
    { key: "maxGross", label: "Gross up to (0 = no limit)", type: "money" },
    { key: "amount", label: "PT per month", type: "money" },
    { key: "februaryAmount", label: "February", type: "money" },
    statusColumn,
  ],
  sections: [
    {
      label: "Slab",
      fields: [
        { name: "state", label: "State", type: "text", required: true, placeholder: "Gujarat" },
        { name: "minGross", label: "Monthly gross from (₹)", type: "money", defaultValue: "0" },
        { name: "maxGross", label: "Monthly gross up to (₹)", type: "money", defaultValue: "0", hint: "0 = no upper limit" },
        { name: "amount", label: "Professional tax per month (₹)", type: "money", defaultValue: "0" },
        { name: "februaryAmount", label: "February amount (₹)", type: "money", defaultValue: "0", hint: "0 = same as other months" },
        statusField,
        { name: "description", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const REGIME_LABELS: Record<string, string> = { NEW: "New regime", OLD: "Old regime" };

const taxDeclarations = master("hr-tax-declarations", "Tax Declarations", "Tax declaration", {
  titleField: "code",
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "employeeId", label: "Employee", type: "reference", reference: EMPLOYEE_REF },
    { key: "financialYear", label: "FY starting", type: "number", sortField: "financialYear" },
    { key: "regime", label: "Regime", type: "label", labels: REGIME_LABELS },
    { key: "sec80C", label: "80C", type: "money" },
    { key: "sec80D", label: "80D", type: "money" },
    { key: "rentPaid", label: "Rent paid", type: "money" },
    { key: "verified", label: "Proofs checked", type: "yesno" },
    statusColumn,
  ],
  sections: [
    {
      label: "Declaration",
      description:
        "One per employee and financial year, amounts for the whole year. Under the new regime only the standard deduction and the employer's NPS apply, so the investment fields are ignored. The Tax Calculation Sheet, Tax Projection and Tax Declaration reports read this.",
      fields: [
        { name: "employeeId", label: "Employee", type: "reference", reference: EMPLOYEE_REF, required: true },
        { name: "financialYear", label: "Financial year starting (April of)", type: "number", required: true, placeholder: "2026", hint: "2026 = FY 2026-27" },
        { name: "regime", label: "Tax regime", type: "select", defaultValue: "NEW", options: opts(REGIME_LABELS) },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        { name: "verified", label: "Proofs checked by HR", type: "checkbox", defaultValue: false },
        statusField,
      ],
    },
    {
      label: "Exemptions & deductions (old regime)",
      fields: [
        { name: "rentPaid", label: "Rent paid in the year (₹)", type: "money", defaultValue: "0", hint: "For the HRA exemption" },
        { name: "metroCity", label: "Lives in a metro (Delhi, Mumbai, Kolkata, Chennai)", type: "checkbox", defaultValue: false },
        { name: "sec80C", label: "80C: PPF, LIC, ELSS, tuition, principal… (₹)", type: "money", defaultValue: "0", hint: "Employee PF is added from payroll; capped at ₹1,50,000 together" },
        { name: "sec80CCD1B", label: "80CCD(1B): own NPS (₹)", type: "money", defaultValue: "0", hint: "Up to ₹50,000" },
        { name: "sec80D", label: "80D: health insurance (₹)", type: "money", defaultValue: "0" },
        { name: "sec80E", label: "80E: education loan interest (₹)", type: "money", defaultValue: "0" },
        { name: "sec80G", label: "80G: donations, qualifying amount (₹)", type: "money", defaultValue: "0" },
        { name: "sec80TTA", label: "80TTA: savings interest (₹)", type: "money", defaultValue: "0", hint: "Up to ₹10,000" },
        { name: "homeLoanInterest", label: "Home loan interest, 24(b) (₹)", type: "money", defaultValue: "0", hint: "Self-occupied: up to ₹2,00,000" },
        { name: "otherDeductions", label: "Other deductions (₹)", type: "money", defaultValue: "0" },
      ],
    },
    {
      label: "Other income & previous employer",
      fields: [
        { name: "otherIncome", label: "Other income to tax here (₹)", type: "money", defaultValue: "0" },
        { name: "previousEmployerSalary", label: "Salary from a previous employer this year (₹)", type: "money", defaultValue: "0" },
        { name: "previousEmployerTds", label: "TDS by the previous employer (₹)", type: "money", defaultValue: "0" },
        { name: "notes", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const payComponents = master("hr-pay-components", "Pay Components", "Pay component", {
  help: "hr-pay-components",
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Component", filterParam: "name", sortField: "name" },
    { key: "kind", label: "Type", type: "label", labels: { EARNING: "Earning", DEDUCTION: "Deduction" }, sortField: "kind" },
    { key: "esiApplicable", label: "In ESI wages", type: "yesno" },
    statusColumn,
  ],
  sections: [
    {
      label: "Component",
      fields: [
        { name: "code", label: "Code", type: "text", required: true, placeholder: "BONUS" },
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Performance bonus" },
        { name: "kind", label: "Type", type: "select", defaultValue: "EARNING", options: [{ value: "EARNING", label: "Earning (added to pay)" }, { value: "DEDUCTION", label: "Deduction (taken from pay)" }] },
        { name: "esiApplicable", label: "Counts towards ESI wages (earnings)", type: "checkbox", defaultValue: true },
        statusField,
        { name: "description", label: "Description", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const LABOUR_PERIOD_LABELS: Record<string, string> = { MONTH: "Each month", CALENDAR_YEAR: "Calendar year (Jan–Dec)", FINANCIAL_YEAR: "Financial year (Apr–Mar)" };

const MONTH_OPTIONS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => ({ value: String(i + 1), label: m }));
/** 0 and 13 are PAYOUT_SAME_MONTH and PAYOUT_NEXT_MONTH (src/models/contractLabour.ts). */
const LABOUR_PAYOUT_OPTIONS = [{ value: "0", label: "The same month" }, { value: "13", label: "The next month" }, ...MONTH_OPTIONS];

const FINE_TYPE_LABELS: Record<string, string> = { FINE: "Fine", DAMAGE_LOSS: "Damage or loss" };

const fines = master("hr-fines", "Fines & Damage Deductions", "Fine / damage deduction", {
  titleField: "code",
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "type", label: "Type", type: "label", labels: FINE_TYPE_LABELS, filterParam: "type" },
    { key: "employeeId", label: "Employee", type: "reference", reference: EMPLOYEE_REF },
    { key: "offenceDate", label: "Date", type: "date", sortField: "offenceDate" },
    { key: "particulars", label: "Act / omission or damage" },
    { key: "wageMonth", label: "Wage month", type: "label", labels: Object.fromEntries(MONTH_OPTIONS.map((o) => [o.value, o.label])) },
    { key: "wageYear", label: "Year", type: "number", sortField: "wageYear" },
    { key: "amount", label: "Amount", type: "money" },
    { key: "showCauseGiven", label: "Show cause given", type: "yesno" },
    { key: "realisedOn", label: "Realised on", type: "date" },
    statusColumn,
  ],
  sections: [
    {
      label: "Fine or deduction",
      description:
        "Code on Wages, 2019: a fine only for an act or omission on the approved list, at most 3% of the wage period's wages, never in instalments (Sec. 19); a deduction for damage or loss only for the employee's neglect or default, never more than the loss (Sec. 21). Both only after the employee was heard. The Register of Fines and the Register of Deductions for Damage or Loss read these. Enter the amount in that month's payroll too (Variable Pay, a deduction whose name contains “fine” or “damage”).",
      fields: [
        { name: "type", label: "Type", type: "select", options: opts(FINE_TYPE_LABELS), defaultValue: "FINE", required: true },
        { name: "employeeId", label: "Employee", type: "reference", reference: EMPLOYEE_REF, required: true },
        { name: "offenceDate", label: "Date of act / omission, or of damage / loss", type: "date", required: true },
        { name: "particulars", label: "Act or omission / particulars of damage or loss", type: "textarea", fullWidth: true, required: true },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        statusField,
      ],
    },
    {
      label: "Show cause",
      fields: [
        { name: "showCauseGiven", label: "Employee was given an opportunity to show cause", type: "checkbox", defaultValue: false, fullWidth: true },
        { name: "showCauseDate", label: "Date heard", type: "date" },
        { name: "heardInPresenceOf", label: "Explanation heard in the presence of", type: "text" },
      ],
    },
    {
      label: "Amount and recovery",
      fields: [
        { name: "wageMonth", label: "Wage period: month", type: "select", options: MONTH_OPTIONS, required: true },
        { name: "wageYear", label: "Wage period: year", type: "number", required: true, placeholder: "2026" },
        { name: "wagesPayable", label: "Wages payable for the period (₹)", type: "money", defaultValue: "0", hint: "0 = read from the payslip" },
        { name: "amount", label: "Amount imposed (₹)", type: "money", required: true },
        { name: "instalments", label: "Instalments", type: "number", defaultValue: 1, hint: "Damage or loss only; a fine is one amount" },
        { name: "realisedOn", label: "Date realised / last recovered", type: "date" },
        { name: "recoveryDetails", label: "Recovery dates and amounts", type: "text", fullWidth: true, placeholder: "07-11-2026 Rs 500; 07-12-2026 Rs 500" },
        { name: "remarks", label: "Remarks", type: "textarea", fullWidth: true },
      ],
    },
  ],
});


const labourIncentiveMatrices = master("hr-labour-incentive-matrices", "Labour Incentive Matrix", "Labour incentive matrix", {
  help: "hr-labour-incentive-matrices",
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Matrix", filterParam: "name", sortField: "name" },
    { key: "period", label: "Days counted over", type: "label", labels: LABOUR_PERIOD_LABELS },
    { key: "basis", label: "Slabs on", type: "label", labels: { DAYS: "Days worked", PERCENT: "% of days in the period" } },
    { key: "slabs", label: "Slabs", type: "count" },
    { key: "contractorIds", label: "Contractors", type: "reference", reference: CONTRACTOR_REF },
    { key: "payoutMonth", label: "Paid in", type: "label", labels: Object.fromEntries(LABOUR_PAYOUT_OPTIONS.map((o) => [o.value, o.label])) },
    statusColumn,
  ],
  sections: [
    {
      label: "Matrix",
      fields: [
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Full month incentive" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        { name: "period", label: "Count days over", type: "select", defaultValue: "MONTH", options: opts(LABOUR_PERIOD_LABELS) },
        { name: "payoutMonth", label: "Add the money to the payroll of", type: "select", defaultValue: "0", options: LABOUR_PAYOUT_OPTIONS, hint: "Can be changed each time on Labour Incentive" },
        statusField,
      ],
    },
    {
      label: "Slabs",
      description: "The highest slab a worker reaches decides the extra wages, e.g. 30 days worked → 1 day's wage.",
      fields: [
        {
          name: "basis",
          label: "Slabs are",
          type: "select",
          defaultValue: "DAYS",
          options: [
            { value: "DAYS", label: "Days worked" },
            { value: "PERCENT", label: "% of the days in the period (100 = every day, February included)" },
          ],
        },
        {
          name: "slabs",
          label: "Slabs",
          type: "lines",
          addLabel: "Add slab",
          defaultValue: [{ minValue: 30, incentiveDays: 1 }],
          columns: [
            { name: "minValue", label: "Worked at least (days or %)", type: "number", required: true },
            { name: "incentiveDays", label: "Incentive (days' wages)", type: "number", required: true },
          ],
        },
      ],
    },
    {
      label: "Who and what counts",
      description: "Present days always count, half days as half. Days are counted separately under each contractor the worker works for.",
      fields: [
        { name: "countWeeklyOff", label: "Count days marked Weekly off", type: "checkbox", defaultValue: false },
        { name: "countHoliday", label: "Count days marked Holiday", type: "checkbox", defaultValue: false },
        { name: "contractorIds", label: "Only these contractors", type: "multiReference", reference: CONTRACTOR_REF, fullWidth: true, hint: "Tick none to include every contractor" },
        { name: "description", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

const incentiveMatrices = master("hr-incentive-matrices", "Incentive Matrix", "Incentive matrix", {
  columns: [
    { key: "code", label: "Code", filterParam: "code", sortField: "code" },
    { key: "name", label: "Matrix", filterParam: "name", sortField: "name" },
    { key: "period", label: "Period", type: "label", labels: { CALENDAR_YEAR: "Calendar year (Jan–Dec)", FINANCIAL_YEAR: "Financial year (Apr–Mar)" } },
    { key: "basis", label: "Slabs on", type: "label", labels: { DAYS: "Days present", PERCENT: "% of days employed" } },
    { key: "slabs", label: "Slabs", type: "count" },
    {
      key: "payoutMonth",
      label: "Paid in",
      type: "label",
      labels: Object.fromEntries(MONTH_OPTIONS.map((o) => [o.value, o.label])),
    },
    statusColumn,
  ],
  sections: [
    {
      label: "Matrix",
      fields: [
        { name: "name", label: "Name", type: "text", required: true, placeholder: "Attendance incentive" },
        { name: "code", label: "Code", type: "text", hint: "Leave blank to number automatically" },
        {
          name: "period",
          label: "Attendance year",
          type: "select",
          defaultValue: "CALENDAR_YEAR",
          options: [
            { value: "CALENDAR_YEAR", label: "Calendar year (January–December)" },
            { value: "FINANCIAL_YEAR", label: "Financial year (April–March)" },
          ],
        },
        { name: "payoutMonth", label: "Paid with the payroll of", type: "select", defaultValue: "1", options: MONTH_OPTIONS, hint: "The first such month after the year ends" },
        statusField,
      ],
    },
    {
      label: "Slabs",
      description: "The highest slab an employee reaches decides their incentive, e.g. 250 days present → 5 days' salary.",
      fields: [
        {
          name: "basis",
          label: "Slabs are",
          type: "select",
          defaultValue: "DAYS",
          options: [
            { value: "DAYS", label: "Days present in the year" },
            { value: "PERCENT", label: "% of the days employed (fair to mid-year joiners)" },
          ],
        },
        {
          name: "slabs",
          label: "Slabs",
          type: "lines",
          addLabel: "Add slab",
          defaultValue: [
            { minValue: 250, incentiveDays: 5 },
            { minValue: 280, incentiveDays: 7 },
          ],
          columns: [
            { name: "minValue", label: "Present at least (days or %)", type: "number", required: true },
            { name: "incentiveDays", label: "Incentive (days' salary)", type: "number", required: true },
          ],
        },
      ],
    },
    {
      label: "What counts as present",
      description: "Marked present days always count, half days as half. Holidays and weekly offs never count.",
      fields: [
        { name: "countOnDuty", label: "On duty / field days", type: "checkbox", defaultValue: true },
        { name: "countUnmarked", label: "Working days left unmarked (payroll pays them as present)", type: "checkbox", defaultValue: true },
        { name: "countPaidLeave", label: "Paid leave", type: "checkbox", defaultValue: false },
      ],
    },
    {
      label: "Day's salary",
      fields: [
        {
          name: "salaryBasis",
          label: "One day's salary is",
          type: "select",
          defaultValue: "GROSS",
          options: [
            { value: "GROSS", label: "Monthly gross ÷ divisor" },
            { value: "BASIC", label: "Monthly basic ÷ divisor" },
          ],
        },
        { name: "dayDivisor", label: "Divisor (days)", type: "number", defaultValue: 30, hint: "Usually 30 or 26" },
        { name: "description", label: "Notes", type: "textarea", fullWidth: true },
      ],
    },
  ],
});

export const HR_RESOURCE_UI: Record<string, ResourceUi> = {
  "hr-salary-structures": salaryStructures,
  "hr-salary-heads": salaryHeads,
  "hr-pt-slabs": ptSlabs,
  "hr-tax-declarations": taxDeclarations,
  "hr-fines": fines,
  "hr-pay-components": payComponents,
  "hr-incentive-matrices": incentiveMatrices,
  "hr-departments": departments,
  "hr-designations": designations,
  "hr-grades": grades,
  "hr-shifts": shifts,
  "hr-holidays": holidays,
  "hr-holiday-calendars": holidayCalendars,
  "hr-leave-types": leaveTypes,
  "hr-leave-groups": leaveGroups,
  "hr-grade-leave-groups": gradeLeaveGroups,
  "hr-attendance-reasons": attendanceReasons,
  "hr-ot-settings": otSettings,
  "hr-ot-matrices": otMatrices,
  "hr-announcements": announcements,
  "hr-employees": employees,
  "hr-contractors": contractors,
  "hr-contract-workers": contractWorkers,
  "hr-labour-incentive-matrices": labourIncentiveMatrices,
  "hr-job-openings": jobOpenings,
  "hr-candidates": candidates,
  "hr-assets": assets,
  "hr-appraisals": appraisals,
  "hr-letter-templates": letterTemplates,
};
