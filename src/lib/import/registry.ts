import type { ImportDefinition } from "./types";

/**
 * Import definitions for the master modules. Each maps spreadsheet columns to
 * the same create payload the API already validates, so an import can never
 * bypass the business rules a manual entry goes through.
 *
 * Transactional documents are deliberately not importable: they move stock and
 * post financial effects through a status workflow, which a bulk spreadsheet
 * upload cannot express safely.
 */
export const IMPORTS: Record<string, ImportDefinition> = {
  customers: {
    resource: "customers",
    title: "Customers",
    duplicateKey: { path: "name", header: "Customer Name" },
    fields: [
      { header: "Customer Name", path: "name", required: true, example: "Blue Horizon Apparel" },
      { header: "Company Name", path: "companyName", example: "Blue Horizon Apparel LLP" },
      { header: "Contact Person", path: "contactPerson", example: "Rahul Mehta" },
      { header: "Phone", path: "phone", required: true, example: "9820011221" },
      { header: "Alternate Phone", path: "alternatePhone", example: "" },
      { header: "Email", path: "email", example: "purchase@bluehorizon.example" },
      { header: "GSTIN", path: "gstin", hint: "15 characters; validated including check digit", example: "24AABCB1234M1ZZ" },
      { header: "Address Line 1", path: "billingAddress.line1", required: true, example: "45 Textile Market" },
      { header: "Address Line 2", path: "billingAddress.line2", example: "" },
      { header: "City", path: "billingAddress.city", required: true, example: "Surat" },
      { header: "State", path: "billingAddress.state", required: true, hint: "Must match a GST state, e.g. Gujarat", example: "Gujarat" },
      { header: "Country", path: "billingAddress.country", required: true, example: "India" },
      { header: "Postal Code", path: "billingAddress.postalCode", example: "395002" },
      { header: "Credit Limit", path: "creditLimit", type: "money", example: "500000" },
      { header: "Credit Days", path: "creditDays", type: "number", example: "30" },
      { header: "Payment Terms", path: "paymentTerms", example: "Net 30" },
    ],
  },

  vendors: {
    resource: "vendors",
    title: "Vendors",
    duplicateKey: { path: "name", header: "Vendor Name" },
    fields: [
      { header: "Vendor Name", path: "name", required: true, example: "Shree Fabrics" },
      { header: "Company Name", path: "companyName", example: "Shree Fabrics Pvt Ltd" },
      { header: "Contact Person", path: "contactPerson", example: "Nitin Patel" },
      { header: "Phone", path: "phone", required: true, example: "9876500011" },
      { header: "Email", path: "email", example: "sales@shreefabrics.example" },
      { header: "GSTIN", path: "gstin", hint: "15 characters; validated including check digit", example: "24AAECS9012P1Z1" },
      { header: "PAN", path: "panNumber", example: "AAECS9012P" },
      { header: "Address Line 1", path: "billingAddress.line1", required: true, example: "Plot 7, Pandesara" },
      { header: "City", path: "billingAddress.city", required: true, example: "Surat" },
      { header: "State", path: "billingAddress.state", required: true, example: "Gujarat" },
      { header: "Country", path: "billingAddress.country", required: true, example: "India" },
      { header: "Credit Limit", path: "creditLimit", type: "money", example: "800000" },
      { header: "Credit Days", path: "creditDays", type: "number", example: "30" },
    ],
  },

  items: {
    resource: "items",
    title: "Items",
    duplicateKey: { path: "name", header: "Item Name" },
    fields: [
      { header: "Item Name", path: "name", required: true, example: "Round Neck T-Shirt" },
      { header: "Description", path: "description", example: "Cotton single jersey tee" },
      {
        header: "Item Type",
        path: "itemType",
        hint: "FINISHED_GOODS, RAW_MATERIAL, CONSUMABLE or SERVICE",
        example: "FINISHED_GOODS",
      },
      {
        header: "Category",
        path: "categoryId",
        hint: "Category name as it appears in the Categories master",
        example: "T-Shirts",
        lookup: { resource: "categories", matchField: "name", label: "Category" },
      },
      {
        header: "Brand",
        path: "brandId",
        hint: "Brand name as it appears in the Brands master",
        example: "Rangoli Basics",
        lookup: { resource: "brands", matchField: "name", label: "Brand" },
      },
      {
        header: "Unit",
        path: "unitId",
        hint: "Unit name, e.g. Pieces",
        example: "Pieces",
        lookup: { resource: "units", matchField: "name", label: "Unit" },
      },
      { header: "HSN Code", path: "hsnCode", example: "6109" },
      { header: "GST Rate %", path: "taxRatePercent", type: "number", example: "5" },
      { header: "Purchase Price", path: "purchasePrice", type: "money", example: "220" },
      { header: "Selling Price", path: "sellingPrice", type: "money", example: "499" },
      { header: "Cost Price", path: "costPrice", type: "money", example: "240" },
      { header: "Minimum Stock", path: "minStock", type: "number", example: "50" },
      { header: "Reorder Level", path: "reorderLevel", type: "number", example: "100" },
      { header: "Style", path: "style", example: "RNT-101" },
      { header: "Season", path: "season", example: "SS26" },
      { header: "Gender", path: "gender", hint: "MENS, WOMENS, UNISEX, BOYS, GIRLS or NA", example: "MENS" },
      { header: "Fabric", path: "fabric", example: "Cotton Single Jersey" },
      { header: "GSM", path: "gsm", type: "number", example: "180" },
      { header: "Composition", path: "composition", example: "100% Cotton" },
    ],
  },

  categories: {
    resource: "categories",
    title: "Categories",
    duplicateKey: { path: "name", header: "Category Name" },
    fields: [
      { header: "Category Name", path: "name", required: true, example: "T-Shirts" },
      { header: "Description", path: "description", example: "Knitted tops" },
    ],
  },

  brands: {
    resource: "brands",
    title: "Brands",
    duplicateKey: { path: "name", header: "Brand Name" },
    fields: [
      { header: "Brand Name", path: "name", required: true, example: "Rangoli Basics" },
      { header: "Description", path: "description", example: "House brand" },
    ],
  },

  units: {
    resource: "units",
    title: "Units",
    duplicateKey: { path: "unitCode", header: "Unit Code" },
    fields: [
      { header: "Unit Code", path: "unitCode", required: true, example: "PCS" },
      { header: "Unit Name", path: "name", required: true, example: "Pieces" },
      { header: "Decimal Places", path: "decimalPlaces", type: "number", hint: "0 for pieces, 2-3 for metres/kg", example: "0" },
    ],
  },

  agents: {
    resource: "agents",
    title: "Agents",
    duplicateKey: { path: "name", header: "Agent Name" },
    fields: [
      { header: "Agent Name", path: "name", required: true, example: "Ketan Shah" },
      { header: "Phone", path: "phone", required: true, example: "9812345670" },
      { header: "Email", path: "email", example: "ketan@example.com" },
      { header: "Commission %", path: "commissionPercent", type: "number", example: "2.5" },
      { header: "City", path: "city", example: "Surat" },
    ],
  },

  transporters: {
    resource: "transporters",
    title: "Transporters",
    duplicateKey: { path: "name", header: "Transporter Name" },
    fields: [
      { header: "Transporter Name", path: "name", required: true, example: "Speedway Logistics" },
      { header: "Contact Person", path: "contactPerson", example: "Imran Shaikh" },
      { header: "Phone", path: "phone", required: true, example: "9800011122" },
      { header: "Email", path: "email", example: "ops@speedway.example" },
      { header: "GSTIN", path: "gstin", example: "24AAFCS3456Q1ZU" },
      { header: "Vehicle Types", path: "vehicleTypes", example: "Truck, Tempo" },
    ],
  },
};

/** Contract labour (HRMS). */
IMPORTS["hr-contractors"] = {
  resource: "hr-contractors",
  title: "Contractors",
  duplicateKey: { path: "name", header: "Contractor Name" },
  fields: [
    { header: "Contractor Name", path: "name", required: true, example: "Ramesh Patel" },
    { header: "Contractor Code", path: "contractorCode", hint: "Leave blank to number automatically", example: "" },
    { header: "Firm Name", path: "firmName", example: "Patel Labour Services" },
    { header: "Mobile", path: "phone", example: "9825012345" },
    { header: "Email", path: "email", example: "ramesh@example.com" },
    { header: "Emergency Contact", path: "emergencyContactName", example: "Kiran Patel" },
    { header: "Emergency Phone", path: "emergencyContactPhone", example: "9825098765" },
    { header: "Address", path: "currentAddress", example: "12 Udhna Road, Surat" },
    {
      header: "Works Under",
      path: "parentContractorId",
      hint: "Code or name of the main contractor (must already exist); blank if engaged directly",
      example: "",
      lookup: { resource: "hr-contractors", matchField: ["contractorCode", "name"], label: "Contractor" },
    },
    { header: "Work Location", path: "workLocation", example: "Unit 2, Sachin GIDC" },
    { header: "Contract From", path: "contractStartDate", type: "date", hint: "DD-MM-YYYY", example: "01-04-2026" },
    { header: "Contract To", path: "contractEndDate", type: "date", hint: "DD-MM-YYYY", example: "31-03-2027" },
    { header: "Labour Licence No", path: "labourLicenceNumber", example: "CLRA/SRT/2026/114" },
    { header: "Licence Valid Until", path: "licenceValidUpto", type: "date", hint: "DD-MM-YYYY", example: "31-03-2027" },
    { header: "Workers Allowed", path: "maxWorkers", type: "number", hint: "0 = no limit", example: "50" },
    { header: "PAN", path: "panNumber", example: "ABCPP1234K" },
    { header: "GSTIN", path: "gstin", example: "" },
    { header: "Bank Name", path: "bankName", example: "HDFC Bank" },
    { header: "Account Number", path: "bankAccountNumber", example: "50100123456789" },
    { header: "IFSC", path: "ifscCode", example: "HDFC0001234" },
    { header: "Day Wage", path: "defaultDailyWage", type: "money", example: "550" },
    {
      header: "Salary Structure",
      path: "salaryStructureId",
      hint: "Code or name of a salary structure (must already exist); splits the wages into heads. Blank = not split",
      example: "",
      lookup: { resource: "hr-salary-structures", matchField: ["code", "name"], label: "Salary structure" },
    },
    { header: "Overtime Paid At", path: "overtimeRateType", hint: "MULTIPLIER (× hourly wage) or FIXED (rate per hour)", example: "MULTIPLIER" },
    { header: "Overtime Multiple", path: "overtimeMultiplier", type: "number", hint: "2 = double rate", example: "2" },
    { header: "Overtime Rate Per Hour", path: "overtimeRatePerHour", type: "money", hint: "Used when Overtime Paid At is FIXED", example: "" },
    { header: "Pay Weekly Offs", path: "weeklyOffPaid", type: "boolean", options: ["Yes", "No"], hint: "Blank = No. Yes pays a day wage for each weekly off to workers who worked in the month", example: "No" },
    { header: "Pay Holidays", path: "holidayPaid", type: "boolean", options: ["Yes", "No"], hint: "Blank = No", example: "No" },
    {
      header: "Sandwich Rule",
      path: "sandwichRule",
      options: ["NONE", "BOTH_SIDES", "EITHER_SIDE"],
      hint: "When a paid weekly off / holiday is withheld: NONE never, BOTH_SIDES when absent on the working day before and after it, EITHER_SIDE when absent on either. Blank = NONE",
      example: "NONE",
    },
  ],
};

IMPORTS["hr-contract-workers"] = {
  resource: "hr-contract-workers",
  title: "Contract Workers",
  duplicateKey: { path: "phone", header: "Mobile Number" },
  fields: [
    { header: "Name", path: "name", required: true, example: "Suresh Kumar" },
    { header: "Mobile Number", path: "phone", required: true, example: "9898012345" },
    { header: "Emergency Number", path: "emergencyPhone", example: "9898054321" },
    {
      header: "Contractors",
      path: "contractorIds",
      required: true,
      hint: "Code or name of each contractor the worker works under, separated by commas, e.g. CON-000001, CON-000003",
      example: "CON-000001",
      lookup: { resource: "hr-contractors", matchField: ["contractorCode", "name"], label: "Contractor", multiple: true },
    },
    { header: "Worker Code", path: "workerCode", hint: "Leave blank to number automatically", example: "" },
    { header: "Gender", path: "gender", hint: "MALE, FEMALE or OTHER", example: "MALE" },
    { header: "Father / Husband Name", path: "fatherOrSpouseName", example: "" },
    { header: "Date of Birth", path: "dateOfBirth", type: "date", hint: "DD-MM-YYYY", example: "" },
    { header: "Address", path: "address", example: "" },
    { header: "Aadhaar", path: "aadhaarNumber", hint: "12 digits", example: "" },
    { header: "Skill Category", path: "skillCategory", hint: "UNSKILLED, SEMI_SKILLED, SKILLED or HIGHLY_SKILLED", example: "SKILLED" },
    { header: "Date of Joining", path: "dateOfJoining", type: "date", hint: "DD-MM-YYYY", example: "01-11-2026" },
    { header: "Day Wage", path: "dailyWage", type: "money", hint: "Blank or 0 = the contractor's day wage", example: "" },
    { header: "Overtime Rate Per Hour", path: "overtimeRatePerHour", type: "money", hint: "Blank or 0 = the contractor's overtime terms", example: "" },
  ],
};

IMPORTS["hr-assets"] = {
  resource: "hr-assets",
  title: "Asset Register",
  duplicateKey: { path: "serialNumber", header: "Serial Number" },
  fields: [
    { header: "Asset Name", path: "name", required: true, example: "Dell Latitude 5440" },
    { header: "Asset Tag", path: "assetTag", hint: "Leave blank to number automatically", example: "" },
    { header: "Category", path: "category", example: "Laptop" },
    { header: "Serial Number", path: "serialNumber", hint: "Used to spot assets already in the register", example: "5CG1234XYZ" },
    { header: "Purchased On", path: "purchaseDate", type: "date", hint: "DD-MM-YYYY", example: "15-04-2026" },
    { header: "Value", path: "value", type: "money", example: "65000" },
    { header: "Condition", path: "condition", hint: "NEW, GOOD, FAIR or DAMAGED", example: "NEW" },
    { header: "Notes", path: "notes", example: "" },
  ],
};

/**
 * Departments and Designations (HRMS). The two masters don't refer to each other: both are picked on the
 * employee, so import them before the employees file. A department's head is an employee, so it can only be
 * named once that employee exists (blank on a first import; set it later on the form).
 */
IMPORTS["hr-departments"] = {
  resource: "hr-departments",
  title: "Departments",
  duplicateKey: { path: "name", header: "Department" },
  extraDuplicateKeys: [{ path: "code", header: "Code" }],
  workspaceLists: true,
  fields: [
    { header: "Department", path: "name", required: true, type: "text", hint: "2–150 characters. A name already in use updates that record", example: "Human Resources" },
    { header: "Code", path: "code", type: "text", hint: "Leave blank to number automatically (DEP-…). A code already in use updates that record", example: "" },
    {
      header: "Department Head",
      path: "headEmployeeId",
      hint: "Optional. Employee Code or name of an employee that already exists; leave blank if there is none yet",
      example: "",
      lookup: { resource: "hr-employees", matchField: ["employeeCode", "name"], label: "Employee", listField: "employeeCode" },
    },
    { header: "Cost Centre", path: "costCenter", type: "text", hint: "Optional", example: "" },
    { header: "Description", path: "description", type: "text", hint: "Optional", example: "" },
    { header: "Status", path: "status", options: ["ACTIVE", "INACTIVE"], hint: "Blank = ACTIVE", example: "ACTIVE" },
  ],
};

IMPORTS["hr-designations"] = {
  resource: "hr-designations",
  title: "Designations",
  duplicateKey: { path: "name", header: "Designation" },
  extraDuplicateKeys: [{ path: "code", header: "Code" }],
  fields: [
    { header: "Designation", path: "name", required: true, type: "text", hint: "2–150 characters. A name already in use updates that record", example: "Senior Executive" },
    { header: "Code", path: "code", type: "text", hint: "Leave blank to number automatically (DSG-…). A code already in use updates that record", example: "" },
    { header: "Description", path: "description", type: "text", hint: "Optional", example: "" },
    { header: "Status", path: "status", options: ["ACTIVE", "INACTIVE"], hint: "Blank = ACTIVE", example: "ACTIVE" },
  ],
};

const YES_NO = ["Yes", "No"];
const byCodeOrName = (resource: string, label: string) => ({ resource, matchField: ["code", "name"], label });

/**
 * Employees (HRMS). Same rules as the employee form: the columns below are the ones the form
 * asks for, and every row goes through the form's own validation. Salary heads (basic, HRA, …)
 * are not columns: they are worked out from the salary structure and amount, as on the form.
 */
IMPORTS["hr-employees"] = {
  resource: "hr-employees",
  title: "Employees",
  duplicateKey: { path: "employeeCode", header: "Employee Code" },
  fullCheck: true,
  workspaceLists: true,
  // Only the gross is typed; the heads come from the salary structure when the row is checked and saved.
  summaryFields: [
    { label: "Basic", path: "basic" },
    { label: "HRA", path: "hra" },
    { label: "Conveyance", path: "conveyance" },
    { label: "Special", path: "specialAllowance" },
    { label: "Other", path: "otherAllowance" },
  ],
  fields: [
    // Personal
    { header: "Employee Name", path: "name", required: true, type: "text", example: "Asha Verma" },
    { header: "Employee Code", path: "employeeCode", type: "text", hint: "Leave blank to number automatically (EMP-…). A code already in use updates that record", example: "" },
    { header: "Mobile Number", path: "phone", required: true, type: "text", example: "9820011221" },
    { header: "Gender", path: "gender", options: ["MALE", "FEMALE", "OTHER"], example: "FEMALE" },
    { header: "Date of Birth", path: "dateOfBirth", type: "date", hint: "DD-MM-YYYY", example: "14-08-1995" },
    { header: "Marital Status", path: "maritalStatus", options: ["SINGLE", "MARRIED", "DIVORCED", "WIDOWED"], example: "SINGLE" },
    { header: "Blood Group", path: "bloodGroup", type: "text", example: "B+" },
    { header: "Father / Spouse Name", path: "fatherOrSpouseName", type: "text", example: "" },
    { header: "Work Email", path: "workEmail", type: "text", example: "asha@company.example" },
    { header: "Personal Email", path: "personalEmail", type: "text", example: "" },
    { header: "Emergency Contact Name", path: "emergencyContactName", type: "text", example: "" },
    { header: "Emergency Contact Phone", path: "emergencyContactPhone", type: "text", example: "" },
    { header: "Current Address", path: "currentAddress", type: "text", example: "" },
    { header: "Permanent Address", path: "permanentAddress", type: "text", example: "" },

    // Job
    {
      header: "Department",
      path: "departmentId",
      required: true,
      hint: "Code or name from Departments (must already exist)",
      example: "Human Resources",
      lookup: byCodeOrName("hr-departments", "Department"),
    },
    {
      header: "Designation",
      path: "designationId",
      required: true,
      hint: "Code or name from Designations (must already exist)",
      example: "Executive",
      lookup: byCodeOrName("hr-designations", "Designation"),
    },
    {
      header: "Grade",
      path: "gradeId",
      required: true,
      hint: "Code or name from Grades; sets the leave days through its leave group",
      example: "G1",
      lookup: byCodeOrName("hr-grades", "Grade"),
    },
    {
      header: "Reports To",
      path: "reportingManagerId",
      hint: "Optional. Employee Code or name of the manager. The manager must already exist (or be imported earlier); leave blank for the first employees. Required only if Payroll Settings makes it mandatory",
      example: "",
      lookup: { resource: "hr-employees", matchField: ["employeeCode", "name"], label: "Manager", listField: "employeeCode" },
    },
    {
      header: "Shift",
      path: "shiftId",
      required: true,
      hint: "Shift name from Shifts",
      example: "General",
      lookup: { resource: "hr-shifts", matchField: ["code", "name"], label: "Shift" },
    },
    {
      header: "Holiday Calendar",
      path: "holidayCalendarId",
      hint: "Optional. Code or name from Holiday Calendars; blank uses the default calendar",
      example: "Default",
      lookup: byCodeOrName("hr-holiday-calendars", "Holiday calendar"),
    },
    {
      header: "Branch",
      path: "branchId",
      hint: "Optional. Branch code or name",
      example: "",
      lookup: byCodeOrName("branches", "Branch"),
    },
    { header: "Work Location", path: "workLocation", required: true, type: "text", example: "Head office" },
    { header: "Employment Type", path: "employmentType", options: ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN", "CONSULTANT"], hint: "Blank = FULL_TIME", example: "FULL_TIME" },
    { header: "Employment Status", path: "employmentStatus", options: ["PROBATION", "CONFIRMED", "ON_NOTICE"], hint: "Blank = PROBATION", example: "PROBATION" },
    { header: "Date of Joining", path: "dateOfJoining", required: true, type: "date", hint: "DD-MM-YYYY", example: "01-04-2026" },
    { header: "Probation End Date", path: "probationEndDate", type: "date", hint: "DD-MM-YYYY", example: "30-09-2026" },
    { header: "Confirmation Date", path: "confirmationDate", type: "date", hint: "DD-MM-YYYY", example: "01-10-2026" },

    // Attendance
    { header: "Punch Card No", path: "punchCardNo", type: "text", hint: "Must not belong to another employee", example: "" },
    { header: "OT Applicable", path: "otApplicable", type: "boolean", options: YES_NO, hint: "Blank = No. Yes needs an OT Setting", example: "No" },
    { header: "OT Setting", path: "otSettingId", hint: "Name of an active OT setting; only with OT Applicable = Yes", example: "", lookup: { resource: "hr-ot-settings", matchField: ["name"], label: "OT setting" } },
    { header: "Permanent WFH", path: "permanentWfh", type: "boolean", options: YES_NO, hint: "Blank = No", example: "No" },

    // Statutory IDs
    { header: "PAN", path: "panNumber", type: "text", hint: "ABCDE1234F", example: "ABCPV1234K" },
    { header: "Aadhaar", path: "aadhaarNumber", type: "text", hint: "12 digits", example: "" },
    { header: "UAN", path: "uanNumber", type: "text", hint: "12 digits", example: "" },
    { header: "PF Number", path: "pfNumber", type: "text", example: "" },
    { header: "ESI Number", path: "esiNumber", type: "text", example: "" },

    // Salary payment
    { header: "Salary Payment Mode", path: "salaryPaymentMode", options: ["BANK", "CASH", "CHEQUE"], hint: "Blank = BANK", example: "BANK" },
    { header: "Bank Name", path: "bankName", type: "text", example: "HDFC Bank" },
    { header: "Bank Account Number", path: "bankAccountNumber", type: "text", example: "50100123456789" },
    { header: "IFSC", path: "ifscCode", type: "text", hint: "HDFC0001234", example: "HDFC0001234" },
    { header: "CRN", path: "crnNumber", type: "text", example: "" },
    { header: "Bonus Applicable", path: "bonusApplicable", type: "boolean", options: YES_NO, hint: "Blank = No", example: "No" },
    { header: "Loan Applicable", path: "loanApplicable", type: "boolean", options: YES_NO, hint: "Blank = No", example: "No" },
    { header: "Advance Applicable", path: "advanceApplicable", type: "boolean", options: YES_NO, hint: "Blank = No", example: "No" },

    // Salary
    {
      header: "Salary Structure",
      path: "salaryStructureId",
      required: true,
      hint: "Code or name from Salary Structures. Its percentages split the gross into basic, HRA, conveyance, special and other allowance",
      example: "Standard",
      lookup: byCodeOrName("hr-salary-structures", "Salary structure"),
    },
    {
      header: "Gross Salary",
      path: "salaryAmount",
      required: true,
      type: "money",
      hint: "Gross only, digits without commas (per month, or per year if Payroll Settings says annual). Basic, HRA and the other heads are not typed: they are calculated from the Salary Structure",
      example: "30000",
    },
    { header: "PF Applicable", path: "pfApplicable", type: "boolean", options: YES_NO, hint: "Blank = Yes", example: "Yes" },
    { header: "ESI Applicable", path: "esiApplicable", type: "boolean", options: YES_NO, hint: "Blank = No", example: "No" },
    { header: "PT Applicable", path: "ptApplicable", type: "boolean", options: YES_NO, hint: "Blank = Yes", example: "Yes" },
    { header: "Professional Tax", path: "professionalTax", type: "money", hint: "Blank = 200", example: "200" },
    { header: "Monthly TDS", path: "monthlyTds", type: "money", hint: "Blank = 0", example: "0" },
  ],
};

/**
 * Shift Rotation (HRMS): one row per employee and rotation. Employees and shifts must already exist.
 * Rows are not duplicates of each other: where two rotations overlap, the one starting later wins.
 */
const rotationShift = (n: string, required = false) => ({
  header: `${n} Shift`,
  path: `shift${n[0]}Id`,
  required,
  hint: required ? "Name of an active shift" : "Optional. Name of an active shift; blank = rotation has fewer shifts",
  // The sample row gets the workspace's first shift in the 1st slot only.
  example: required ? "General" : "",
  lookup: { resource: "hr-shifts", matchField: ["name"], label: "Shift" },
});
IMPORTS["hr-shift-rotations"] = {
  resource: "hr-shift-rotations",
  title: "Shift Rotation",
  fullCheck: true,
  workspaceLists: true,
  fields: [
    {
      header: "Employee Code",
      path: "employeeId",
      required: true,
      hint: "Employee Code (or name) of an employee that already exists",
      example: "EMP-000001",
      lookup: { resource: "hr-employees", matchField: ["employeeCode", "name"], label: "Employee", listField: "employeeCode" },
    },
    rotationShift("1st", true),
    rotationShift("2nd"),
    rotationShift("3rd"),
    rotationShift("4th"),
    { header: "Change Every (Days)", path: "rotateEveryDays", required: true, type: "number", hint: "Days on each shift before moving to the next: 7 = weekly, 1 = daily", example: "7" },
    { header: "From Date", path: "fromDate", required: true, type: "date", hint: "The day the 1st shift starts (DD-MM-YYYY)", example: "01-12-2026" },
    { header: "To Date", path: "toDate", type: "date", hint: "Optional. Blank = until changed", example: "" },
    { header: "Notes", path: "notes", type: "text", hint: "Optional", example: "" },
  ],
};

export function getImportDefinition(resource: string): ImportDefinition | undefined {
  return IMPORTS[resource];
}

export function listImportable() {
  return Object.values(IMPORTS).map((i) => ({ resource: i.resource, title: i.title }));
}
