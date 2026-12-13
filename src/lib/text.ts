const NAMED: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  ndash: "–", mdash: "—", hellip: "…", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™",
  euro: "€", pound: "£", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä",
  zwnj: "", zwj: "", shy: "", ensp: " ", emsp: " ", thinsp: " ",
};

// "I&#39;d" -> "I'd". Gmail snippets and HTML bodies carry entities.
export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return n ? String.fromCodePoint(n) : m;
      } catch {
        return m;
      }
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

// Plain-text mail is often hard-wrapped at ~72-78 characters. Join those lines back
// into paragraphs; blank lines, lists and short lines stay as written.
function unwrap(t: string) {
  const lines = t.split("\n");
  const prose = lines.filter((l) => l.trim() && !/^\s*>/.test(l));
  const longest = Math.max(0, ...prose.map((l) => l.length));
  if (longest > 80 || prose.filter((l) => l.length >= 60).length < 2) return t;
  const out: string[] = [];
  for (const l of lines) {
    const prev = out[out.length - 1];
    const joinable =
      prev != null && prev.length >= 55 && prev.trim() && l.trim() && !/^\s*>/.test(prev) && !/^\s*>/.test(l) && !/^\s*([-*•]|\d+[.)])\s/.test(l);
    if (joinable) out[out.length - 1] = `${prev.trimEnd()} ${l.trimStart()}`;
    else out.push(l);
  }
  return out.join("\n");
}

const tidy = (t: string) =>
  decodeEntities(t)
    .replace(/\r/g, "")
    .replace(/[​‌‍﻿]/g, "")
    .replace(/ /g, " ")
    .replace(/[ \t]+\n/g, "\n");

// The whole message, readable: entities decoded, hard wraps joined, a repeated
// subject line on top dropped.
export function readable(body: string | null | undefined, subject?: string | null) {
  if (!body) return "";
  let t = tidy(body).replace(/^[ \t]+/gm, (m) => (m.length >= 4 ? "" : m));
  const first = t.trimStart().split("\n")[0]?.trim();
  if (subject && first && first.toLowerCase() === subject.trim().toLowerCase()) t = t.trimStart().slice(first.length);
  return unwrap(t).replace(/\n{3,}/g, "\n\n").trim();
}

// Message bodies arrive with the whole thread quoted underneath. Keep only what
// this message added; the rest is already in the timeline.
export function newPart(body: string | null | undefined, subject?: string | null) {
  if (!body) return "";
  let t = tidy(body);
  const cuts = [
    /\n\s*On [\s\S]{3,160}?wrote:\s*\n/i,
    /\n\s*On (Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n]{0,120}\n?[^\n]{0,120}wrote:/i,
    /\n-{2,}\s*Original Message\s*-{2,}/i,
    /\n_{8,}\s*\n\s*From:/i,
    /\nFrom: .{1,200}\n(Sent|Date): /i,
    /\n-------- Original message --------/i,
    /\nSent from my (iPhone|Galaxy|iPad)[\s\S]*$/i,
    /\nGet Outlook for (iOS|Android)[\s\S]*$/i,
    /\s_{6,}[\s\S]*$/,
    /\s—{4,}[\s\S]*$/,
    /\n--\s*\n[\s\S]*$/,
  ];
  for (const re of cuts) {
    const m = t.match(re);
    if (m && m.index != null && m.index > 0) t = t.slice(0, m.index);
  }
  t = t
    .split("\n")
    .filter((l) => !/^\s*>/.test(l))
    .join("\n");
  return readable(t, subject);
}

export const toHtml = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((p) => `<div>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br />")}</div>`)
    .join("<div><br /></div>");

const BLOCK = "p|div|li|ul|ol|h[1-6]|tr|table|blockquote|section|article|header|footer|center|pre";

// HTML mail to plain text. Source whitespace collapses like a browser would; block
// elements and <br> become line breaks, so paragraphs survive.
export function htmlToText(html: string | null | undefined) {
  if (!html) return "";
  const outlook = /MsoNormal/i.test(html);
  let t = html
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ")
    // An empty paragraph (Outlook's blank line) is a blank line.
    .replace(/<p\b[^>]*>(?:\s|&nbsp;|&#160;|<\/?o:p>|<br\s*\/?>)*<\/p\s*>/gi, "\u0001\n\u0001")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\u0001- ")
    // A paragraph ends with a blank line, except Outlook, which writes one <p> per line.
    .replace(/<\/p\s*>/gi, outlook ? "\u0001" : "\n\n")
    .replace(new RegExp(`</?(${BLOCK})\\b[^>]*>`, "gi"), "\u0001")
    .replace(/<[^>]+>/g, "");
  t = decodeEntities(t)
    .replace(/ /g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/[ \t]*\u0001[ \t]*/g, "\u0001")
    // A block boundary right after a line break adds nothing (<div>text<br></div>).
    .replace(/\n\u0001+/g, "\n")
    .replace(/\u0001+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n");
  return t.trim();
}
