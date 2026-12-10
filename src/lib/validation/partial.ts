/**
 * An update changes only the fields it sends. Zod 4 fills a field's `.default()` even inside `.partial()`,
 * so a parsed partial update carries every defaulted field, sent or not: saved as it is, a field left out
 * of the request (hidden on the form, outside the user's permissions, or not sent by the app) would be reset
 * to its default — an employee's salary to 0, a ticked flag back to its default, a shipping charge to 0.
 * Call this on the parsed values with the raw request body.
 */
export function onlySentFields<T extends Record<string, unknown>>(parsed: T, body: unknown): T {
  const sent = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  for (const key of Object.keys(parsed)) if (!Object.prototype.hasOwnProperty.call(sent, key)) delete parsed[key];
  return parsed;
}
