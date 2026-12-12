"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Modal from "@/components/ui/Modal";
import SearchBox from "@/components/ui/SearchBox";
import { sanitizeLetterHtml, htmlText } from "@/lib/hr/letterHtml";
import { LETTER_FIELD_GROUPS, letterToken, type LetterFieldGroup } from "@/lib/hr/letterFields";

/*
 * A small word processor for letter templates: styles, bold / italic /
 * underline / strike, super- and subscript, font and size, colour and
 * highlight, lists, alignment, links, tables, undo / redo, and an
 * "Emp / Other Details" picker that inserts {{Field}} placeholders.
 *
 * It edits HTML in a contentEditable page. What it hands the form is only a
 * draft: the server cleans it (sanitizeLetterHtml) on every save, and pasted
 * content is cleaned the same way on the way in.
 */

const FIELD_SETS: Record<string, LetterFieldGroup[]> = { letter: LETTER_FIELD_GROUPS };
const SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36];
const FONTS = ["Arial", "Calibri", "Cambria", "Georgia", "Times New Roman", "Verdana", "Courier New"];
const BLOCKS: { value: string; label: string }[] = [
  { value: "p", label: "Normal" },
  { value: "h1", label: "Heading 1" },
  { value: "h2", label: "Heading 2" },
  { value: "h3", label: "Heading 3" },
  { value: "h4", label: "Heading 4" },
  { value: "blockquote", label: "Quote" },
  { value: "pre", label: "Preformatted" },
];

/** True when the editor holds nothing worth saving (an empty paragraph, a lone <br>). */
function isBlank(html: string): boolean {
  return htmlText(html) === "" && !/<(table|hr)\b/i.test(html);
}

function exec(command: string, value?: string) {
  document.execCommand(command, false, value);
}

const Svg = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);

const ICONS = {
  ul: (
    <Svg>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4" cy="6" r="1" fill="currentColor" />
      <circle cx="4" cy="12" r="1" fill="currentColor" />
      <circle cx="4" cy="18" r="1" fill="currentColor" />
    </Svg>
  ),
  ol: (
    <Svg>
      <path d="M10 6h10M10 12h10M10 18h10M4 4v4M3 14h2l-2 3h2" />
    </Svg>
  ),
  left: (
    <Svg>
      <path d="M4 6h16M4 10h10M4 14h16M4 18h10" />
    </Svg>
  ),
  center: (
    <Svg>
      <path d="M4 6h16M7 10h10M4 14h16M7 18h10" />
    </Svg>
  ),
  right: (
    <Svg>
      <path d="M4 6h16M10 10h10M4 14h16M10 18h10" />
    </Svg>
  ),
  justify: (
    <Svg>
      <path d="M4 6h16M4 10h16M4 14h16M4 18h16" />
    </Svg>
  ),
  link: (
    <Svg>
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </Svg>
  ),
  table: (
    <Svg>
      <rect x="3" y="4" width="18" height="16" rx="1" />
      <path d="M3 10h18M3 15h18M9 4v16M15 4v16" />
    </Svg>
  ),
  undo: (
    <Svg>
      <path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />
    </Svg>
  ),
  redo: (
    <Svg>
      <path d="m15 14 5-5-5-5M20 9H9a5 5 0 0 0 0 10h3" />
    </Svg>
  ),
  clear: (
    <Svg>
      <path d="M6 4h12M12 4l-4 16M4 20l16-16" />
    </Svg>
  ),
  hr: (
    <Svg>
      <path d="M3 12h18" />
    </Svg>
  ),
};

/** The table cell holding the caret, if any. */
function currentCell(root: HTMLElement | null): HTMLTableCellElement | null {
  const sel = window.getSelection();
  let node: Node | null = sel?.anchorNode ?? null;
  while (node && node !== root) {
    if (node instanceof HTMLTableCellElement) return node;
    node = node.parentNode;
  }
  return null;
}

function tableHtml(rows: number, cols: number): string {
  const cell = '<td style="border: 1px solid #555; padding: 4px 8px">&nbsp;</td>';
  const row = `<tr>${cell.repeat(cols)}</tr>`;
  return `<table style="border-collapse: collapse; width: 100%"><tbody>${row.repeat(rows)}</tbody></table><p><br></p>`;
}

type TableAction = "row" | "col" | "delRow" | "delCol" | "delTable";
const TABLE_ACTIONS: { value: TableAction; label: string }[] = [
  { value: "row", label: "Add row below" },
  { value: "col", label: "Add column right" },
  { value: "delRow", label: "Delete row" },
  { value: "delCol", label: "Delete column" },
  { value: "delTable", label: "Delete table" },
];

/** Toolbar controls keep the editor's selection: a mousedown would otherwise move the focus away from it. */
function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="rteBtn" title={label} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {children}
    </button>
  );
}

/** A dropdown that acts once per pick and goes back to showing its name. */
function ToolMenu({ label, options, width, onOpen, onPick }: { label: string; options: { value: string; label: string }[]; width: string; onOpen: () => void; onPick: (v: string) => void }) {
  return (
    <select
      className="rteSelect"
      aria-label={label}
      title={label}
      value=""
      style={{ width }}
      onMouseDown={onOpen}
      onChange={(e) => {
        if (e.target.value) onPick(e.target.value);
      }}
    >
      <option value="">{label}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function ToolColour({ label, initial, onOpen, onPick, children }: { label: string; initial: string; onOpen: () => void; onPick: (colour: string) => void; children: ReactNode }) {
  return (
    <label className="rteBtn rteColour" title={label} onMouseDown={onOpen}>
      {children}
      <input type="color" aria-label={label} defaultValue={initial} onChange={(e) => onPick(e.target.value)} />
    </label>
  );
}

export default function RichTextEditor({
  id,
  value,
  onChange,
  fields = "letter",
  invalid,
  readOnly,
}: {
  id: string;
  value: string;
  onChange: (html: string) => void;
  fields?: string;
  invalid?: boolean;
  /** Shows the text without the toolbar and without editing (view mode). */
  readOnly?: boolean;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const lastEmitted = useRef<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const [tableSize, setTableSize] = useState({ rows: 3, cols: 3 });
  const [search, setSearch] = useState("");
  const groups = FIELD_SETS[fields] ?? LETTER_FIELD_GROUPS;

  // Enter starts a new paragraph (<p>), not a <div>, as in a word processor.
  useEffect(() => {
    exec("defaultParagraphSeparator", "p");
  }, []);

  // Loads the stored template, and any value set from outside, without disturbing typing.
  useEffect(() => {
    const el = editorRef.current;
    if (!el || value === lastEmitted.current) return;
    el.innerHTML = value || "<p><br></p>";
    lastEmitted.current = value;
  }, [value]);

  function emit() {
    const el = editorRef.current;
    if (!el) return;
    const html = isBlank(el.innerHTML) ? "" : el.innerHTML;
    lastEmitted.current = html;
    onChange(html);
  }

  function rememberSelection() {
    const sel = window.getSelection();
    const el = editorRef.current;
    if (sel && sel.rangeCount > 0 && el && el.contains(sel.anchorNode)) savedRange.current = sel.getRangeAt(0).cloneRange();
  }

  /** Puts the caret back where it was before a dropdown or dialog took the focus. */
  function restoreSelection() {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (savedRange.current && sel) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    } else if (sel) {
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }

  function run(command: string, val?: string) {
    restoreSelection();
    exec("styleWithCSS", "true");
    exec(command, val);
    rememberSelection();
    emit();
  }

  /** execCommand only sizes text 1–7, so the text is sized 7 and those <font> tags become spans in points. */
  function setSize(pt: number) {
    restoreSelection();
    exec("styleWithCSS", "false");
    exec("fontSize", "7");
    const el = editorRef.current;
    el?.querySelectorAll('font[size="7"]').forEach((f) => {
      const span = document.createElement("span");
      span.style.fontSize = `${pt}pt`;
      span.innerHTML = f.innerHTML;
      f.replaceWith(span);
    });
    rememberSelection();
    emit();
  }

  function insertHtml(html: string) {
    restoreSelection();
    exec("insertHTML", html);
    rememberSelection();
    emit();
  }

  function insertField(key: string) {
    insertHtml(`${letterToken(key)}&nbsp;`);
    setPicker(false);
    setSearch("");
  }

  function tableAction(action: TableAction) {
    restoreSelection();
    const cell = currentCell(editorRef.current);
    if (!cell) return;
    const row = cell.parentElement as HTMLTableRowElement;
    const table = cell.closest("table");
    if (!table) return;
    const index = cell.cellIndex;
    if (action === "row") {
      const copy = row.cloneNode(true) as HTMLTableRowElement;
      copy.querySelectorAll("td,th").forEach((c) => (c.innerHTML = "&nbsp;"));
      row.after(copy);
    } else if (action === "col") {
      table.querySelectorAll("tr").forEach((tr) => {
        const ref = tr.children[index];
        if (!ref) return;
        const c = ref.cloneNode(false) as HTMLElement;
        c.innerHTML = "&nbsp;";
        ref.after(c);
      });
    } else if (action === "delRow") {
      if (table.querySelectorAll("tr").length <= 1) table.remove();
      else row.remove();
    } else if (action === "delCol") {
      if (row.children.length <= 1) table.remove();
      else table.querySelectorAll("tr").forEach((tr) => tr.children[index]?.remove());
    } else {
      table.remove();
    }
    emit();
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups.map((g) => ({ ...g, fields: g.fields.filter((f) => f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q)) })).filter((g) => g.fields.length > 0);
  }, [groups, search]);

  return (
    <div className="rte" data-invalid={invalid || undefined} data-readonly={readOnly || undefined}>
      <div className="rteToolbar" role="toolbar" aria-label="Formatting">
        <div className="rteGroup">
          <ToolMenu label="Style" width="7.5rem" options={BLOCKS} onOpen={rememberSelection} onPick={(v) => run("formatBlock", v)} />
        </div>
        <div className="rteGroup">
          <ToolButton label="Bold (Ctrl+B)" onClick={() => run("bold")}>
            <b>B</b>
          </ToolButton>
          <ToolButton label="Italic (Ctrl+I)" onClick={() => run("italic")}>
            <i style={{ fontFamily: "serif" }}>I</i>
          </ToolButton>
          <ToolButton label="Underline (Ctrl+U)" onClick={() => run("underline")}>
            <u>U</u>
          </ToolButton>
          <ToolButton label="Strikethrough" onClick={() => run("strikeThrough")}>
            <s>S</s>
          </ToolButton>
          <ToolButton label="Superscript" onClick={() => run("superscript")}>
            <span>
              x<sup>2</sup>
            </span>
          </ToolButton>
          <ToolButton label="Subscript" onClick={() => run("subscript")}>
            <span>
              x<sub>2</sub>
            </span>
          </ToolButton>
        </div>
        <div className="rteGroup">
          <ToolMenu label="Font" width="7.5rem" options={FONTS.map((f) => ({ value: f, label: f }))} onOpen={rememberSelection} onPick={(v) => run("fontName", v)} />
          <ToolMenu label="Size" width="5rem" options={SIZES.map((n) => ({ value: String(n), label: `${n} pt` }))} onOpen={rememberSelection} onPick={(v) => setSize(Number(v))} />
        </div>
        <div className="rteGroup">
          <ToolColour label="Text colour" initial="#000000" onOpen={rememberSelection} onPick={(c) => run("foreColor", c)}>
            <span className="rteColourGlyph">A</span>
          </ToolColour>
          <ToolColour label="Highlight" initial="#ffff00" onOpen={rememberSelection} onPick={(c) => run("hiliteColor", c)}>
            <span className="rteColourGlyph rteHighlight">A</span>
          </ToolColour>
        </div>
        <div className="rteGroup">
          <ToolButton label="Bulleted list" onClick={() => run("insertUnorderedList")}>
            {ICONS.ul}
          </ToolButton>
          <ToolButton label="Numbered list" onClick={() => run("insertOrderedList")}>
            {ICONS.ol}
          </ToolButton>
          <ToolButton label="Align left" onClick={() => run("justifyLeft")}>
            {ICONS.left}
          </ToolButton>
          <ToolButton label="Align centre" onClick={() => run("justifyCenter")}>
            {ICONS.center}
          </ToolButton>
          <ToolButton label="Align right" onClick={() => run("justifyRight")}>
            {ICONS.right}
          </ToolButton>
          <ToolButton label="Justify" onClick={() => run("justifyFull")}>
            {ICONS.justify}
          </ToolButton>
        </div>
        <div className="rteGroup">
          <ToolButton label="Insert link" onClick={() => (rememberSelection(), setLinkOpen(true))}>
            {ICONS.link}
          </ToolButton>
          <ToolButton label="Insert table" onClick={() => (rememberSelection(), setTableOpen(true))}>
            {ICONS.table}
          </ToolButton>
          <ToolMenu label="Table" width="5.5rem" options={TABLE_ACTIONS} onOpen={rememberSelection} onPick={(v) => tableAction(v as TableAction)} />
          <ToolButton label="Horizontal line" onClick={() => run("insertHorizontalRule")}>
            {ICONS.hr}
          </ToolButton>
          <ToolButton label="Page break" onClick={() => insertHtml('<div style="page-break-after: always; break-after: page"></div><p><br></p>')}>
            <span style={{ fontSize: "0.7rem", fontWeight: 600 }}>PB</span>
          </ToolButton>
          <ToolButton label="Clear formatting" onClick={() => run("removeFormat")}>
            {ICONS.clear}
          </ToolButton>
        </div>
        <div className="rteGroup">
          <ToolButton label="Undo (Ctrl+Z)" onClick={() => run("undo")}>
            {ICONS.undo}
          </ToolButton>
          <ToolButton label="Redo (Ctrl+Y)" onClick={() => run("redo")}>
            {ICONS.redo}
          </ToolButton>
        </div>
      </div>

      <div className="rteCanvas">
        <div
          id={id}
          ref={editorRef}
          className="rtePage"
          contentEditable={!readOnly}
          suppressContentEditableWarning
          aria-readonly={readOnly || undefined}
          role="textbox"
          aria-multiline="true"
          aria-invalid={invalid || undefined}
          onInput={emit}
          onBlur={() => (rememberSelection(), emit())}
          onKeyUp={rememberSelection}
          onMouseUp={rememberSelection}
          onPaste={(e) => {
            // Pasted Word or web content is cleaned like the server will clean it, so what you see is what is saved.
            const html = e.clipboardData.getData("text/html");
            if (!html) return;
            e.preventDefault();
            exec("insertHTML", sanitizeLetterHtml(html));
            emit();
          }}
        />
      </div>

      <div className="rteFoot">
        <button type="button" className="button buttonPrimary buttonSm" onMouseDown={rememberSelection} onClick={() => setPicker(true)}>
          Emp / Other Details
        </button>
        <span className="hrMuted">Fields are written as {"{{Name}}"} and filled in for each employee when letters are generated.</span>
      </div>

      {picker && (
        <Modal title="Select employee / other details" subtitle="Click a field to put it where the cursor is." onClose={() => setPicker(false)} width="30rem">
          <div style={{ marginBottom: "0.75rem" }}>
            <SearchBox value={search} onChange={setSearch} placeholder="Search fields…" width="100%" />
          </div>
          <div className="rteFieldList">
            {filtered.map((g) => (
              <div key={g.label}>
                <div className="rteFieldGroup">{g.label}</div>
                {g.fields.map((f) => (
                  <button key={f.key} type="button" className="rteFieldItem" onClick={() => insertField(f.key)}>
                    <span>{f.label}</span>
                    <code>{letterToken(f.key)}</code>
                  </button>
                ))}
              </div>
            ))}
            {filtered.length === 0 && <p className="hrMuted">No field matches “{search}”.</p>}
          </div>
        </Modal>
      )}

      {linkOpen && (
        <Modal
          title="Insert link"
          onClose={() => setLinkOpen(false)}
          width="26rem"
          footer={
            <>
              <button type="button" className="button buttonGhost" onClick={() => setLinkOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button buttonPrimary"
                disabled={!/^(https?:\/\/\S+|mailto:\S+|tel:\S+)$/i.test(linkUrl.trim())}
                onClick={() => {
                  setLinkOpen(false);
                  const url = linkUrl.trim();
                  const sel = savedRange.current;
                  if (sel && !sel.collapsed) run("createLink", url);
                  else insertHtml(`<a href="${url.replace(/"/g, "&quot;").replace(/</g, "&lt;")}">${url.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</a>&nbsp;`);
                }}
              >
                Insert
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor={`${id}-link`}>Web or mail address</label>
            <input id={`${id}-link`} className="input" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://example.com or mailto:hr@example.com" autoFocus />
          </div>
        </Modal>
      )}

      {tableOpen && (
        <Modal
          title="Insert table"
          onClose={() => setTableOpen(false)}
          width="22rem"
          footer={
            <>
              <button type="button" className="button buttonGhost" onClick={() => setTableOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button buttonPrimary"
                onClick={() => {
                  setTableOpen(false);
                  insertHtml(tableHtml(tableSize.rows, tableSize.cols));
                }}
              >
                Insert
              </button>
            </>
          }
        >
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
            <div className="field">
              <label htmlFor={`${id}-rows`}>Rows</label>
              <input id={`${id}-rows`} className="input" type="number" min={1} max={50} value={tableSize.rows} onChange={(e) => setTableSize((t) => ({ ...t, rows: Math.min(50, Math.max(1, Number(e.target.value) || 1)) }))} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-cols`}>Columns</label>
              <input id={`${id}-cols`} className="input" type="number" min={1} max={12} value={tableSize.cols} onChange={(e) => setTableSize((t) => ({ ...t, cols: Math.min(12, Math.max(1, Number(e.target.value) || 1)) }))} />
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
