"use client";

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
import { IconClose } from "@/components/icons";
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
}

interface PreviewResult {
  title: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  duplicateRows: number;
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
}) {
  const base = apiBase ?? `/api/masters/${resource}/import`;
  const extraKey = JSON.stringify(extra ?? {});
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const toast = useToast();
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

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

  async function downloadTemplate(format: "xlsx" | "csv") {
    setBusy(format === "csv" ? "template-csv" : "template");
    setError(null);
    try {
      const query = new URLSearchParams(extra ?? {});
      if (format === "csv") query.set("format", "csv");
      const res = await fetch(`${base}/template${query.size > 0 ? `?${query}` : ""}`, { credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message ?? `Could not download template (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `${resource}-import-template.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed");
    } finally {
      setBusy(null);
    }
  }

  async function send(path: string, more?: Record<string, string>) {
    if (!file) throw new Error("Choose a file first");
    const form = new FormData();
    form.append("file", file);
    for (const [k, v] of Object.entries({ ...extra, ...more })) form.append(k, v);

    const res = await fetch(`${base}/${path}`, {
      method: "POST",
      body: form,
      credentials: "include",
    });
    const body = await res.json().catch(() => ({}));
    if (!body?.success) throw new Error(body?.message ?? `Request failed (${res.status})`);
    return body;
  }

  async function runPreview(selected?: File) {
    const target = selected ?? file;
    if (!target) return;
    setBusy("preview");
    setError(null);
    setDone(null);
    setPreview(null);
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setBusy(null);
    }
  }

  async function runImport() {
    setBusy("import");
    setError(null);
    try {
      const body = await send("commit", { skipDuplicates: String(skipDuplicates) });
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

  const canImport = preview && preview.errorRows === 0 && preview.validRows + (skipDuplicates ? 0 : preview.duplicateRows) > 0;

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
            Download the template, fill it in, then upload to preview before saving.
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

      <DialogContent sx={{ p: 2.5 }}>
        {headerSlot && <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center", mb: 2 }}>{headerSlot}</Box>}
        <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap", alignItems: "center", mb: 2 }}>
          <Button
            variant="outlined"
            size="small"
            onClick={() => downloadTemplate("xlsx")}
            disabled={busy !== null}
            startIcon={busy === "template" ? <CircularProgress size={14} /> : undefined}
            sx={{ textTransform: "none", fontWeight: 600 }}
          >
            {busy === "template" ? "Preparing..." : "Download Excel template"}
          </Button>
          <Button
            variant="outlined"
            size="small"
            onClick={() => downloadTemplate("csv")}
            disabled={busy !== null}
            startIcon={busy === "template-csv" ? <CircularProgress size={14} /> : undefined}
            sx={{ textTransform: "none", fontWeight: 600 }}
          >
            {busy === "template-csv" ? "Preparing..." : "Download CSV template"}
          </Button>

          <Button variant="outlined" component="label" size="small" sx={{ textTransform: "none" }}>
            Choose File
            <input
              key={extraKey}
              ref={fileRef}
              type="file"
              hidden
              accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                // The picker's filter can be switched to "All files", so check the file here too.
                if (f && !/\.(xlsx|csv)$/i.test(f.name)) {
                  setFile(null);
                  setPreview(null);
                  setDone(null);
                  setError(
                    /\.xls$/i.test(f.name)
                      ? `"${f.name}" is an old Excel file (.xls). Open it in Excel and use Save As → Excel Workbook (.xlsx), or CSV.`
                      : `"${f.name}" can't be imported. Choose an Excel (.xlsx) or CSV (.csv) file.`
                  );
                  e.target.value = "";
                  return;
                }
                setFile(f);
                setDone(null);
                if (f) runPreview(f);
              }}
            />
          </Button>
          {file && (
            <Typography variant="caption" sx={{ color: "text.primary", fontWeight: 500 }}>
              {file.name}
            </Typography>
          )}

          {busy === "preview" && (
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, color: "text.secondary" }}>
              <CircularProgress size={14} />
              <Typography variant="caption">Validating…</Typography>
            </Box>
          )}
        </Box>

        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {done && <Alert severity="success" sx={{ mb: 2 }}>{done}</Alert>}

        {preview && (
          <Box sx={{ mt: 1 }}>
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }}>
              <Chip label={`Total: ${preview.totalRows}`} size="small" variant="outlined" />
              <Chip label={`Ready: ${preview.validRows}`} size="small" color="success" />
              <Chip label={`Duplicates: ${preview.duplicateRows}`} size="small" color="warning" />
              <Chip label={`Errors: ${preview.errorRows}`} size="small" color="error" />
            </Box>

            {preview.missingHeaders.length > 0 && (
              <Alert severity="error" sx={{ mb: 2 }}>
                Missing required column(s): {preview.missingHeaders.join(", ")}. Use the sample template.
              </Alert>
            )}

            {preview.duplicateRows > 0 && (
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
                  {preview.rows.map((r) => {
                    const status = r.errors.length > 0 ? "ERROR" : r.duplicate ? "DUPLICATE" : "READY";
                    const chipColor = status === "ERROR" ? "error" : status === "DUPLICATE" ? "warning" : "success";

                    return (
                      <TableRow key={r.row} hover>
                        <TableCell sx={{ fontFamily: "monospace", fontSize: "0.75rem" }}>{r.row}</TableCell>
                        <TableCell>
                          <Chip label={status} size="small" color={chipColor} sx={{ height: 20, fontSize: "0.6875rem", fontWeight: 700 }} />
                        </TableCell>
                        <TableCell>
                          {r.errors.length > 0 ? (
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
          {busy === "import" ? "Importing..." : `Import ${preview?.validRows ?? 0} record(s)`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
