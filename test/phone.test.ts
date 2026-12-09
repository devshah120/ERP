import { describe, it, expect } from "vitest";
import { phoneProblem, isValidPhone, phoneSchema, optionalPhoneSchema } from "@/lib/validation/phone";

describe("phoneProblem", () => {
  it.each([
    "9106315912",
    "98765 43210",
    "98765-43210",
    "2226001234",
    "09876543210",
    "022-26001234",
    "(022) 2600 1234",
    "919876543210",
    "+91 98765 43210",
    "+919876543210",
    "+1 415 555 0100",
    "+44 20 7946 0958",
    "  9876543210  ",
  ])("accepts %s", (value) => {
    expect(phoneProblem(value)).toBeNull();
  });

  it.each([
    ["", "Enter the phone number"],
    ["12345", "Phone number must have 10 digits"],
    ["987654321", "Phone number must have 10 digits"],
    ["98765432101", "Phone number is too long. Use + and the country code for a foreign number"],
    ["0987654321", "Enter 10 digits without the leading 0, or 11 with it"],
    ["98765abc10", "Phone number can only have digits, spaces, - ( ) and a leading +"],
    ["98765+43210", "Phone number can only have digits, spaces, - ( ) and a leading +"],
    ["+91 98765 4321", "Enter 10 digits after +91"],
    ["+91 0987654321", "Enter 10 digits after +91"],
    ["+0 123 456 789", "Country code can't start with 0"],
    ["+1 234", "Phone number is too short"],
    ["+1 2345 6789 0123 4567", "Phone number is too long"],
  ])("refuses %j", (value, message) => {
    expect(phoneProblem(value)).toBe(message);
  });

  it("isValidPhone mirrors phoneProblem", () => {
    expect(isValidPhone("9876543210")).toBe(true);
    expect(isValidPhone("12345")).toBe(false);
  });
});

describe("phone schemas", () => {
  it("phoneSchema requires a valid number and trims it", () => {
    expect(phoneSchema().parse(" 98765 43210 ")).toBe("98765 43210");
    expect(phoneSchema().safeParse("").success).toBe(false);
    expect(phoneSchema().safeParse(undefined).success).toBe(false);
    expect(phoneSchema().safeParse("12345").error?.issues[0].message).toBe("Phone number must have 10 digits");
    expect(phoneSchema("Enter the mobile number").safeParse("").error?.issues[0].message).toBe("Enter the mobile number");
  });

  it("optionalPhoneSchema keeps blanks (so an edit can clear the field) and checks the rest", () => {
    expect(optionalPhoneSchema().parse(undefined)).toBeUndefined();
    expect(optionalPhoneSchema().parse("  ")).toBe("");
    expect(optionalPhoneSchema().parse("+91 98765 43210")).toBe("+91 98765 43210");
    expect(optionalPhoneSchema().safeParse("abc").success).toBe(false);
  });
});

describe("phone schema issues", () => {
  it("a blank required phone gives one issue, not a second from the format check", () => {
    const issues = phoneSchema("Enter the mobile number").safeParse("").error?.issues ?? [];
    expect(issues.map((i) => i.message)).toEqual(["Enter the mobile number"]);
  });
});
