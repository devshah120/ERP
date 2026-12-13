"use client";

import { beginActivity } from "@/lib/api/activity";
import { useRef, useState, type ReactNode } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { IconClose, IconDownload, IconFile, IconUpload } from "@/components/icons";
import { useToast } from "@/components/ui/Toast";
import { useEscapeHandler } from "@/lib/shortcuts/ShortcutProvider";

interface RowError {
  row: number;
  column?: string;
  message: string;
}

interface PreviewRow {
  row: number;
  values: Record<string, unknown>;
  summary?: string;
  errors: RowError[];
  duplicate?: boolean;
  /** Master imports: what the row changes on the existing record it is for. */
  changes?: { column: string; from: string; to: string }[];
}

/** UPDATE: changes an existing record; DUPLICATE: an existing record that already reads like the row (or, in attendance imports, a day already saved). */
type RowStatus = "READY" | "UPDATE" | "DUPLICATE" | "ERROR";

function rowStatus(r: PreviewRow): RowStatus {
  if (r.errors.length > 0) return "ERROR";
  if (!r.duplicate) return "READY";
  return (r.changes?.length ?? 0) > 0 ? "UPDATE" : "DUPLICATE";
}

interface PreviewResult {
  title: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  duplicateRows: number;
  /** Present on master imports, whose rows for existing records update them. */
  updateRows?: number;
  unchangedRows?: number;
  rows: PreviewRow[];
  errors: RowError[];
  detectedHeaders: string[];
  missingHeaders: string[];
}

/**
 * Import flow: download template → upload → preview with row-level errors →
 * commit. Nothing is written until the user confirms.
 */
export default function ImportDialog({
  resource,
  title,
  onClose,
  onImported,
  apiBase,
  extra,
  headerSlot,
  summaryLabel = "Salary split",
  updateSheet = false,
  updateOnly = false,
}: {
  resource: string;
  title: string;
  onClose: () => void;
  onImported: () => void;
  /** Where the template / preview / commit live; the generic master import by default. */
  apiBase?: string;
  /** Sent with the template request and with every upload (e.g. the month an attendance file is for). */
  extra?: Record<string, string>;
  /** Controls shown above the buttons (e.g. the month picker); changing `extra` clears the chosen file. */
  headerSlot?: ReactNode;
  /** Label for a row's calculated summary. */
  summaryLabel?: string;
  /** Offer the Update sheet: the saved records with their Record ID, to change and upload back (`/update-sheet`). */
  updateSheet?: boolean;
  /** The module's sheet only changes saved records (new ones are added on the form). */
  updateOnly?: boolean;
}) {
  const base = apiBase ?? `/api/masters/${resource}/import`;
  const extraKey = JSON.stringify(extra ?? {});
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const toast = useToast();
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  /** Which rows the preview table shows: all, or one status (clicking a count chip). */
  const [show, setShow] = useState<RowStatus | "ALL">("ALL");
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  /** Master imports: rows for existing records update them unless the user unticks this. */
  const [updateExisting, setUpdateExisting] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [seenExtra, setSeenExtra] = useState(extraKey);
  if (seenExtra !== extraKey) {
    // The upload belongs to the month it was checked against: choosing another starts over.
    setSeenExtra(extraKey);
    setFile(null);
    setPreview(null);
    setDone(null);
    setError(null);
  }

  useEscapeHandler(onClose, busy === null);

  async function downloadTemplate(format: "xlsx" | "csv", kind: "template" | "update-sheet" = "template") {
    setBusy(`${kind}${format === "csv" ? "-csv" : ""}`);
    setError(null);
    const endActivity = beginActivity();
    try {
      const query = new URLSearchParams(extra ?? {});
      if (format === "csv") query.set("format", "csv");
      const res = await fetch(`${base}/${kind}${query.size > 0 ? `?${query}` : ""}`, { credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message ?? `Could not download ${kind === "update-sheet" ? "the update sheet" : "template"} (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `${resource}-${kind === "update-sheet" ? "update-sheet" : "import-template"}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed");
    } finally {
      endActivity();
      setBusy(null);
    }
  }

  async function send(path: string, more?: Record<string, string>) {
    if (!file) throw new Error("Choose a file first");
    const form = new FormData();
    form.append("file", file);
    for (const [k, v] of Object.entries({ ...extra, ...more })) form.append(k, v);

    const endActivity = beginActivity();
    try {
      const res = await fetch(`${base}/${path}`, {
        method: "POST",
        body: form,
        credentials: "include",
      });
      const body = await res.json().catch(() => ({}));
      if (!body?.success) throw new Error(body?.message ?? `Request failed (${res.status})`);
      return body;
    } finally {
      endActivity();
    }
  }

  async function runPreview(selected?: File) {
    const target = selected ?? file;
    if (!target) return;
    setBusy("preview");
    setError(null);
    setDone(null);
    setPreview(null);
    const endActivity = beginActivity();
    try {
      const form = new FormData();
      form.append("file", target);
      for (const [k, v] of Object.entries(extra ?? {})) form.append(k, v);
      const res = await fetch(`${base}/preview`, {
        method: "POST",
        body: form,
        credentials: "include",
      });
      const body = await res.json().catch(() => ({}));
      if (!body?.success) throw new Error(body?.message ?? `Preview failed (${res.status})`);
      setPreview(body.data);
      // Rows with errors are what needs attention, so a file with any opens on them.
      setShow(body.data?.errorRows > 0 ? "ERROR" : "ALL");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      endActivity();
      setBusy(null);
    }
  }

  async function runImport() {
    setBusy("import");
    setError(null);
    try {
      const body = await send("commit", updatable ? { existing: updateExisting ? "update" : "skip" } : { skipDuplicates: String(skipDuplicates) });
      // With an approval scheme for adding these records, the whole file waits for approval.
      const held = body?.data?.pendingApproval === true;
      setDone(body.message ?? "Imported");
      if (held) toast.info("Import sent for approval", body.message);
      else toast.success("Import complete", body.message);
      setPreview(null);
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(null);
    }
  }

  function pickFile(f: File | null) {
    if (!f) return;
    // The picker's filter can be switched to "All files", and drops aren't filtered at all.
    if (!/\.(xlsx|csv)$/i.test(f.name)) {
      setFile(null);
      setPreview(null);
      setDone(null);
      setError(
        /\.xls$/i.test(f.name)
          ? `"${f.name}" is an old Excel file (.xls). Open it in Excel and use Save As → Excel Workbook (.xlsx), or CSV.`
          : `"${f.name}" can't be imported. Choose an Excel (.xlsx) or CSV (.csv) file.`
      );
      return;
    }
    setFile(f);
    setDone(null);
    runPreview(f);
  }

  // Master imports update existing records; other imports (attendance) only skip or rewrite unchanged rows.
  const updatable = preview?.updateRows !== undefined;
  const updates = updatable && updateExisting ? (preview?.updateRows ?? 0) : 0;
  const canImport = preview && preview.errorRows === 0 && preview.validRows + updates + (updatable || skipDuplicates ? 0 : preview.duplicateRows) > 0;
  const importLabel = updatable
    ? [preview!.validRows > 0 || updates === 0 ? `Import ${preview!.validRows} new` : null, updates > 0 ? `${preview!.validRows > 0 ? "update" : "Update"} ${updates}` : null].filter(Boolean).join(", ")
    : `Import ${preview?.validRows ?? 0} record(s)`;

  return (
    <Dialog
      open
      onClose={busy === null ? onClose : undefined}
      maxWidth="md"
      fullWidth
      slotProps={{
        paper: {
          elevation: 6,
          sx: {
            borderRadius: 3,
            overflow: "hidden",
          },
        },
      }}
    >
      <DialogTitle
        sx={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          p: 2.5,
          borderBottom: "1px solid",
          borderColor: "divider",
        }}
      >
        <Box>
          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: "1.125rem" }}>
            Import {title}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ fontSize: "0.8125rem", mt: 0.5 }}>
            {updateSheet
              ? "Download the template to add records, or the update sheet to change saved ones; upload it to preview before saving."
              : "Download the template, fill it in, then upload to preview before saving."}
          </Typography>
        </Box>
        <IconButton
          aria-label="Close"
          onClick={onClose}
          disabled={busy !== null}
          size="small"
          sx={{ color: "text.secondary", mt: -0.5, mr: -0.5 }}
        >
          <IconClose />
        </IconButton>
      </DialogTitle>

      {/* MUI drops the content's top padding after a title; "&&" puts it back. */}
      <DialogContent sx={{ "&&": { p: 2.5 }, display: "flex", flexDirection: "column", gap: 2.5 }}>
        {headerSlot && <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center" }}>{headerSlot}</Box>}

        <Box>
          <StepLabel n={1}>{updateSheet ? "Get the template or the update sheet" : "Get the template"}</StepLabel>
          <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
            <Button
              variant="outlined"
              size="small"
              onClick={() => downloadTemplate("xlsx")}
              disabled={busy !== null}
              startIcon={busy === "template" ? <CircularProgress size={14} /> : <IconDownload width={16} height={16} />}
              sx={{ textTransform: "none", fontWeight: 600 }}
            >
              {busy === "template" ? "Preparing..." : "Excel template (.xlsx)"}
            </Button>
            <Button
              variant="outlined"
              size="small"
              onClick={() => downloadTemplate("csv")}
              disabled={busy !== null}
              startIcon={busy === "template-csv" ? <CircularProgress size={14} /> : <IconDownload width={16} height={16} />}
              sx={{ textTransform: "none", fontWeight: 600 }}
            >
              {busy === "template-csv" ? "Preparing..." : "CSV template (.csv)"}
            </Button>
          </Box>
          {updateSheet && (
            <Box sx={{ mt: 1.5 }}>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.75 }}>
                {updateOnly ? "This module's sheet changes saved records only: " : "To change saved records: "}
                the update sheet lists every {title.toLowerCase()} record with its Record ID. Edit the cells and upload it below.
              </Typography>
              <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
                <Button
                  variant="outlined"
                  size="small"
                  color="secondary"
                  onClick={() => downloadTemplate("xlsx", "update-sheet")}
                  disabled={busy !== null}
                  startIcon={busy === "update-sheet" ? <CircularProgress size={14} /> : <IconDownload width={16} height={16} />}
                  sx={{ textTransform: "none", fontWeight: 600 }}
                >
                  {busy === "update-sheet" ? "Preparing..." : "Update sheet (.xlsx)"}
                </Button>
                <Button
                  variant="outlined"
                  size="small"
                  color="secondary"
                  onClick={() => downloadTemplate("csv", "update-sheet")}
                  disabled={busy !== null}
                  startIcon={busy === "update-sheet-csv" ? <CircularProgress size={14} /> : <IconDownload width={16} height={16} />}
                  sx={{ textTransform: "none", fontWeight: 600 }}
                >
                  {busy === "update-sheet-csv" ? "Preparing..." : "Update sheet (.csv)"}
                </Button>
              </Box>
            </Box>
          )}
        </Box>

        <Box>
          <StepLabel n={2}>Upload the filled file</StepLabel>
          <Box
            component="label"
            onDragOver={(e) => {
              e.preventDefault();
              if (busy === null) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (busy === null) pickFile(e.dataTransfer.files?.[0] ?? null);
            }}
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1.5,
              px: 2,
              py: 1.75,
              border: "1.5px dashed",
              borderColor: dragging ? "primary.main" : "divider",
              borderRadius: 2,
              bgcolor: dragging ? "action.hover" : "transparent",
              cursor: busy === null ? "pointer" : "default",
              transition: "border-color 120ms, background-color 120ms",
              "&:hover": busy === null ? { borderColor: "primary.main" } : undefined,
            }}
          >
            <Box
              sx={{
                display: "grid",
                placeItems: "center",
                width: 36,
                height: 36,
                flexShrink: 0,
                borderRadius: "50%",
                bgcolor: "action.hover",
                color: "primary.main",
              }}
            >
              {busy === "preview" ? <CircularProgress size={16} /> : file ? <IconFile width={18} height={18} /> : <IconUpload width={18} height={18} />}
            </Box>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="body2" sx={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {busy === "preview" ? "Validating…" : file ? file.name : "Choose a file or drag it here"}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {file ? "Click to choose a different file" : "Excel (.xlsx) or CSV (.csv). Nothing is saved until you confirm."}
              </Typography>
            </Box>
            <input
              key={extraKey}
              ref={fileRef}
              type="file"
              hidden
              disabled={busy !== null}
              accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
              onChange={(e) => {
                pickFile(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
          </Box>
        </Box>

        {error && <Alert severity="error">{error}</Alert>}
        {done && <Alert severity="success">{done}</Alert>}

        {preview && (
          <Box>
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }}>
              {(
                (updatable
                  ? [
                      { key: "ALL", label: `Total: ${preview.totalRows}`, color: "default", count: preview.totalRows },
                      { key: "READY", label: `New: ${preview.validRows}`, color: "success", count: preview.validRows },
                      { key: "UPDATE", label: `Update: ${preview.updateRows ?? 0}`, color: "info", count: preview.updateRows ?? 0 },
                      { key: "DUPLICATE", label: `Unchanged: ${preview.unchangedRows ?? 0}`, color: "default", count: preview.unchangedRows ?? 0 },
                      { key: "ERROR", label: `Errors: ${preview.errorRows}`, color: "error", count: preview.errorRows },
                    ]
                  : [
                      { key: "ALL", label: `Total: ${preview.totalRows}`, color: "default", count: preview.totalRows },
                      { key: "READY", label: `Ready: ${preview.validRows}`, color: "success", count: preview.validRows },
                      { key: "DUPLICATE", label: `Duplicates: ${preview.duplicateRows}`, color: "warning", count: preview.duplicateRows },
                      { key: "ERROR", label: `Errors: ${preview.errorRows}`, color: "error", count: preview.errorRows },
                    ]) as { key: RowStatus | "ALL"; label: string; color: "default" | "success" | "info" | "warning" | "error"; count: number }[]
              ).map((c) => {
                const active = show === c.key;
                return (
                  <Chip
                    key={c.key}
                    label={c.label}
                    size="small"
                    color={c.color}
                    // The chosen filter is filled, the others outlined; a chip with nothing behind it can't be chosen.
                    variant={active ? "filled" : "outlined"}
                    onClick={c.count > 0 || c.key === "ALL" ? () => setShow(c.key) : undefined}
                    aria-pressed={active}
                    sx={{ fontWeight: active ? 700 : 500 }}
                  />
                );
              })}
              <Typography variant="caption" color="text.secondary" sx={{ alignSelf: "center", ml: 0.5 }}>
                {show === "ALL" ? "Click a count to show only those rows" : "Showing only these rows · click Total for all"}
              </Typography>
            </Box>

            {preview.missingHeaders.length > 0 && (
              <Alert severity="error" sx={{ mb: 2 }}>
                Missing required column(s): {preview.missingHeaders.join(", ")}. Use the sample template.
              </Alert>
            )}

            {updatable && (preview.updateRows ?? 0) > 0 && (
              <FormControlLabel
                control={<Checkbox size="small" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} />}
                label={
                  <Typography variant="body2" sx={{ fontSize: "0.8125rem" }}>
                    Update {preview.updateRows} existing record(s) with the file&apos;s values (blank cells keep what is saved)
                  </Typography>
                }
                sx={{ mb: 1.5 }}
              />
            )}

            {!updatable && preview.duplicateRows > 0 && (
              <FormControlLabel
                control={
                  <Checkbox
                    size="small"
                    checked={skipDuplicates}
                    onChange={(e) => setSkipDuplicates(e.target.checked)}
                  />
                }
                label={
                  <Typography variant="body2" sx={{ fontSize: "0.8125rem" }}>
                    Skip {preview.duplicateRows} row(s) that already exist
                  </Typography>
                }
                sx={{ mb: 1.5 }}
              />
            )}

            <TableContainer sx={{ maxHeight: 320, border: "1px solid", borderColor: "divider", borderRadius: 2 }}>
              <Table size="small" stickyHeader>
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ width: 60, fontWeight: 700 }}>Row</TableCell>
                    <TableCell sx={{ width: 100, fontWeight: 700 }}>Status</TableCell>
                    <TableCell sx={{ fontWeight: 700 }}>Details</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {preview.rows.map((r, index) => {
                    const status = rowStatus(r);
                    if (show !== "ALL" && status !== show) return null;
                    const chipColor = status === "ERROR" ? "error" : status === "UPDATE" ? "info" : status === "DUPLICATE" ? (updatable ? "default" : "warning") : "success";
                    const chipLabel = updatable ? { READY: "NEW", UPDATE: updateExisting ? "UPDATE" : "SKIP", DUPLICATE: "UNCHANGED", ERROR: "ERROR" }[status] : status;

                    return (
                      // One spreadsheet row can give several lines (a Day1…Day31 attendance sheet), so the index keeps keys unique.
                      <TableRow key={`${r.row}-${index}`} hover>
                        <TableCell sx={{ fontFamily: "monospace", fontSize: "0.75rem" }}>{r.row}</TableCell>
                        <TableCell>
                          <Chip label={chipLabel} size="small" color={chipColor} sx={{ height: 20, fontSize: "0.6875rem", fontWeight: 700 }} />
                        </TableCell>
                        <TableCell>
                          {r.errors.length === 0 && r.duplicate && r.changes ? (
                            r.changes.length === 0 ? (
                              <Typography variant="caption" color="text.secondary">
                                Already saved like this — nothing to change
                              </Typography>
                            ) : (
                              <Box component="ul" sx={{ m: 0, pl: 2 }}>
                                {r.changes.slice(0, 6).map((c) => (
                                  <Typography key={c.column} component="li" variant="caption" sx={{ display: "list-item" }}>
                                    <strong>{c.column}: </strong>
                                    <Box component="span" sx={{ color: "text.secondary", textDecoration: "line-through" }}>{c.from}</Box> → {c.to}
                                  </Typography>
                                ))}
                                {r.changes.length > 6 && (
                                  <Typography component="li" variant="caption" color="text.secondary" sx={{ display: "list-item" }}>
                                    and {r.changes.length - 6} more
                                  </Typography>
                                )}
                              </Box>
                            )
                          ) : r.errors.length > 0 ? (
                            <Box component="ul" sx={{ m: 0, pl: 2 }}>
                              {r.errors.map((e, i) => (
                                <Typography key={i} component="li" variant="caption" sx={{ color: "error.main", display: "list-item" }}>
                                  {e.column ? <strong>{e.column}: </strong> : null}
                                  {e.message}
                                </Typography>
                              ))}
                            </Box>
                          ) : (
                            <Typography variant="caption" color="text.secondary">
                              {Object.entries(r.values)
                                .filter(([, v]) => typeof v !== "object" && v !== undefined && v !== "")
                                .slice(0, 4)
                                .map(([k, v]) => `${k}: ${v}`)
                                .join(" · ")}
                              {r.summary && (
                                <Box component="span" sx={{ display: "block", mt: 0.25, color: "text.primary", fontWeight: 600 }}>
                                  {summaryLabel}: {r.summary}
                                </Box>
                              )}
                            </Typography>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          </Box>
        )}
      </DialogContent>

      <DialogActions sx={{ p: 2, px: 2.5, borderTop: "1px solid", borderColor: "divider", bgcolor: "var(--surface-subtle, #f8fbfd)" }}>
        {preview && preview.errorRows > 0 && (
          <Typography variant="caption" color="error.main" sx={{ mr: "auto" }}>
            Fix the {preview.errorRows} highlighted row(s) and upload again — nothing has been saved.
          </Typography>
        )}
        <Button variant="outlined" color="inherit" onClick={onClose} disabled={busy !== null}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={runImport}
          disabled={!canImport || busy !== null}
          startIcon={busy === "import" ? <CircularProgress size={14} color="inherit" /> : undefined}
          disableElevation
        >
          {busy === "import" ? "Importing..." : importLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function StepLabel({ n, children }: { n: number; children: ReactNode }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.25 }}>
      <Box
        sx={{
          display: "grid",
          placeItems: "center",
          width: 20,
          height: 20,
          borderRadius: "50%",
          bgcolor: "primary.main",
          color: "primary.contrastText",
          fontSize: "0.6875rem",
          fontWeight: 700,
        }}
      >
        {n}
      </Box>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {children}
      </Typography>
    </Box>
  );
}
