import { z } from "zod";

/**
 * Phone numbers, one rule for every phone field (server schemas, Excel import
 * and the forms, which call phoneProblem() for instant feedback).
 *
 * The number is kept as typed (spaces and dashes included); only the digits
 * are checked. Accepted:
 *   - 10 digits not starting with 0           98765 43210, 22 2600 1234
 *   - 0 + 10 digits (trunk prefix)            09876543210, 022-26001234
 *   - 91 + 10 digits                          919876543210
 *   - + country code: +91 needs 10 digits after it, any other code
 *     8–15 digits in all (E.164)              +91 98765 43210, +1 415 555 0100
 * Letters and other symbols are refused.
 */

export const PHONE_MAX_LENGTH = 20;

/** Characters a phone field may contain: digits, spaces, - ( ) . and one leading +. */
const ALLOWED = /^\+?[\d\s\-().]+$/;

/** What is wrong with a non-blank phone number, or null when it is fine. */
export function phoneProblem(raw: string): string | null {
  const value = raw.trim();
  if (value === "") return "Enter the phone number";
  if (value.length > PHONE_MAX_LENGTH) return "Phone number is too long";
  if (!ALLOWED.test(value)) return "Phone number can only have digits, spaces, - ( ) and a leading +";

  const digits = value.replace(/\D/g, "");

  if (value.startsWith("+")) {
    if (digits.startsWith("0")) return "Country code can't start with 0";
    if (digits.startsWith("91")) {
      return digits.length === 12 && digits[2] !== "0" ? null : "Enter 10 digits after +91";
    }
    if (digits.length < 8) return "Phone number is too short";
    if (digits.length > 15) return "Phone number is too long";
    return null;
  }

  if (digits.length === 10) return digits.startsWith("0") ? "Enter 10 digits without the leading 0, or 11 with it" : null;
  if (digits.length === 11 && digits.startsWith("0")) return null;
  if (digits.length === 12 && digits.startsWith("91") && digits[2] !== "0") return null;
  if (digits.length < 10) return "Phone number must have 10 digits";
  return "Phone number is too long. Use + and the country code for a foreign number";
}

export const isValidPhone = (value: string) => phoneProblem(value) === null;

/** Checks a non-blank value; a blank is left to the schema (required message, or allowed). */
const checked = (value: string, ctx: z.RefinementCtx) => {
  if (value === "") return;
  const problem = phoneProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
};

/** A phone number that must be given. */
export const phoneSchema = (requiredMessage = "Enter the phone number") =>
  z.string({ error: requiredMessage }).trim().min(1, requiredMessage).superRefine(checked);

/**
 * An optional phone number. A blank stays "" so an edit can clear the field;
 * anything else must be a valid number.
 */
export const optionalPhoneSchema = () =>
  z
    .string()
    .trim()
    .superRefine(checked)
    .optional();
