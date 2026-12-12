import { sendDocumentEmail } from "@/lib/documents/email";
import { LICENCE_MODULE_LABELS, LICENCE_MODULES } from "@/lib/licence/modules";
import type { LicenceRecord } from "@/lib/licence/service";

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const dmy = (d: string) => d.split("-").reverse().join("-");
const limitText = (v: number | null) => (v === null ? "No limit" : String(v));

/**
 * Tells a company's registered email about its licence. The key travels as a
 * `.lic` attachment, never in the message text. Returns a plain outcome so the
 * Super Admin sees whether it went out; a mail problem never undoes the key.
 */
export async function emailLicence(record: LicenceRecord): Promise<{ sent: boolean; note: string }> {
  const hrms = record.products.includes("HRMS");
  const modules = record.modules.length >= LICENCE_MODULES.length ? "All modules" : record.modules.map((m) => LICENCE_MODULE_LABELS[m]).join(", ");
  const rows: [string, string][] = [
    ["Company", record.company.name],
    ["Type", record.type.charAt(0) + record.type.slice(1).toLowerCase()],
    ["Valid", `${dmy(record.validFrom)} to ${dmy(record.validTo)}`],
    ["Plan", record.plan],
    ...(hrms ? ([["HR modules", modules], ["Employees", limitText(record.limits.employees)]] as [string, string][]) : []),
    ...(hrms && record.limits.contractors !== null ? ([["Contractors", limitText(record.limits.contractors)], ["Contract workers", limitText(record.limits.contractWorkers)]] as [string, string][]) : []),
  ];
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <p>Hello,</p>
  <p>Your licence for <strong>${esc(record.company.name)}</strong> is ready. The licence file is attached to this email.</p>
  <table style="border-collapse:collapse;font-size:14px;">${rows.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#64748b;">${esc(k)}</td><td style="padding:4px 0;"><strong>${esc(v)}</strong></td></tr>`).join("")}</table>
  <p>To use it, sign in as the owner and open Settings &rarr; Licence, then choose the attached file or paste its contents. If your licence has expired, the Renew screen asks for the same key.</p>
  <p style="color:#94a3b8;font-size:12px;">Keep this file safe. It works only for the company registered with this email address.</p>
  </body></html>`;
  try {
    await sendDocumentEmail({ to: record.company.email, subject: `Your licence for ${record.company.name}`, html, attachments: [{ filename: "licence.lic", content: record.key }] });
    return { sent: true, note: `Emailed to ${record.company.email}.` };
  } catch (err) {
    const why = err instanceof Error ? err.message : "Email failed";
    return { sent: false, note: `The key was not emailed: ${why}` };
  }
}
