import { describe, it, expect } from "vitest";
import { sanitizeLetterHtml, fillLetter, fieldsUsed, htmlText } from "@/lib/hr/letterHtml";
import { LETTER_FIELD_GROUPS, LETTER_FIELD_KEYS, LETTER_TYPES, LETTER_TYPE_RULES, LETTER_TYPE_LABELS } from "@/lib/hr/letterFields";

describe("sanitizeLetterHtml", () => {
  it("keeps formatting: paragraphs, emphasis, lists, tables, alignment, sizes and colours", () => {
    const html =
      '<p style="text-align: center"><b>Dear</b> <i>Asha</i>, <u>u</u> <s>s</s> x<sup>2</sup></p>' +
      '<ul><li>One</li></ul><ol start="3"><li>Two</li></ol>' +
      '<table style="border-collapse: collapse; width: 100%"><tbody><tr><td colspan="2" style="border: 1px solid #555">Cell</td></tr></tbody></table>' +
      '<p><span style="font-size: 14pt; color: rgb(200, 0, 0); background-color: #ff0">Big</span> <font face="Georgia" size="3">old</font></p><br><hr>';
    expect(sanitizeLetterHtml(html)).toBe(html.replace("<br>", "<br>").replace("<hr>", "<hr>"));
  });

  it("drops scripts, frames, styles, forms and images with everything inside them", () => {
    const out = sanitizeLetterHtml('<p>Hi</p><script>alert(1)</script><style>p{}</style><iframe src="x"></iframe><svg><g onload="x()"/></svg><img src=x onerror="alert(1)"><textarea>t</textarea><p>Bye</p>');
    expect(out).toBe("<p>Hi</p><p>Bye</p>");
  });

  it("drops event handlers, unknown attributes and unknown tags but keeps their text", () => {
    expect(sanitizeLetterHtml('<p onclick="x()" class="c" id="i" data-x="1">A</p><custom-tag>B</custom-tag><marquee>C</marquee>')).toBe("<p>A</p>BC");
  });

  it("keeps only web, mail and phone links, opened in a new tab", () => {
    expect(sanitizeLetterHtml('<a href="https://example.com">x</a>')).toBe('<a href="https://example.com" target="_blank" rel="noopener noreferrer">x</a>');
    expect(sanitizeLetterHtml('<a href="mailto:hr@example.com">m</a>')).toContain('href="mailto:hr@example.com"');
    for (const bad of ["javascript:alert(1)", "java\tscript:alert(1)", "&#106;avascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>x</script>", "vbscript:x"]) {
      expect(sanitizeLetterHtml(`<a href="${bad}">x</a>`), bad).toBe("<a>x</a>");
    }
  });

  it("keeps only safe style declarations", () => {
    expect(sanitizeLetterHtml('<p style="color: red; position: fixed; z-index: 9">x</p>')).toBe('<p style="color: red">x</p>');
    expect(sanitizeLetterHtml('<p style="background-image: url(https://evil/x.png)">x</p>')).toBe("<p>x</p>");
    expect(sanitizeLetterHtml('<p style="color: expression(alert(1))">x</p>')).toBe("<p>x</p>");
    expect(sanitizeLetterHtml('<p style="width: &#117;rl(x)">x</p>')).toBe("<p>x</p>");
  });

  it("never lets a stray < through as markup", () => {
    expect(sanitizeLetterHtml("a < b and <script")).toBe("a &lt; b and &lt;script");
    expect(sanitizeLetterHtml("<p>1 &lt; 2 &amp; 3</p>")).toBe("<p>1 &lt; 2 &amp; 3</p>");
    expect(sanitizeLetterHtml('<p title="x" style="color: red" ">x</p>')).not.toContain("<p title");
    expect(sanitizeLetterHtml("<!-- note --><p>x</p>")).toBe("<p>x</p>");
  });

  it("drops a dangerous block left open to the end", () => {
    expect(sanitizeLetterHtml("<p>ok</p><script>alert(1)")).toBe("<p>ok</p>");
  });

  it("escapes attribute values", () => {
    expect(sanitizeLetterHtml(`<td title='a"b' width='50"><script>'>x</td>`)).toBe("<td>x</td>");
    expect(sanitizeLetterHtml('<a href="https://x.com/?a=1&amp;b=&quot;2">x</a>')).toContain('href="https://x.com/?a=1&amp;b=&quot;2"');
  });
});

describe("fillLetter", () => {
  it("escapes text values, writes html values as they are, and leaves unknown fields as typed", () => {
    const out = fillLetter("<p>Dear {{Initial}} {{ EmployeeName }}, {{Missing}} {{Logo}}</p>", {
      text: { Initial: "Mr.", EmployeeName: "<b>Ravi</b> & Co" },
      html: { Logo: '<img src="/x">' },
    });
    expect(out).toBe('<p>Dear Mr. &lt;b&gt;Ravi&lt;/b&gt; &amp; Co, {{Missing}} <img src="/x"></p>');
  });

  it("lists the fields a template uses", () => {
    expect(fieldsUsed("{{A}} {{B}} {{A}} {{ C }}")).toEqual(["A", "B", "C"]);
    expect(htmlText("<p>&nbsp;</p><p><br></p>")).toBe("");
  });
});

describe("letter field catalog", () => {
  it("has unique keys, and a rule and label for every letter type", () => {
    const keys = LETTER_FIELD_GROUPS.flatMap((g) => g.fields.map((f) => f.key));
    expect(new Set(keys).size).toBe(keys.length);
    expect(LETTER_FIELD_KEYS.size).toBe(keys.length);
    for (const t of LETTER_TYPES) {
      expect(LETTER_TYPE_RULES[t]).toBeTruthy();
      expect(LETTER_TYPE_LABELS[t]).toBeTruthy();
    }
  });
});
