import { Fragment } from "react";

// Just enough markdown for project notes: headings, paragraphs, lists, tables, bold, code
// and links. Notes are written by Ishaan or Claude, never by outside senders.
function inline(s: string, key: string) {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${n++}`;
    if (t.startsWith("**")) out.push(<strong key={k} className="font-semibold text-ink">{t.slice(2, -2)}</strong>);
    else if (t.startsWith("`")) out.push(<code key={k} className="rounded bg-surface-hover px-1 text-[12px]">{t.slice(1, -1)}</code>);
    else if (t.startsWith("[")) {
      const [, label, href] = /\[([^\]]+)\]\(([^)]+)\)/.exec(t)!;
      out.push(<a key={k} href={href.endsWith(".md") ? `?doc=${href.replace(/\.md$/, "")}` : href} target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer" className="text-primary underline-offset-2 hover:underline">{label}</a>);
    } else out.push(<a key={k} href={t} target="_blank" rel="noreferrer" className="break-all text-primary underline-offset-2 hover:underline">{t}</a>);
    last = m.index + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const k = `b${i}`;
    if (!l.trim()) { i++; continue; }
    const h = /^(#{1,4})\s+(.*)/.exec(l);
    if (h) {
      const cls = h[1].length === 1 ? "font-serif text-2xl text-ink mt-2" : h[1].length === 2 ? "mt-6 text-base font-semibold text-ink" : "mt-4 text-sm font-semibold text-ink";
      blocks.push(<div key={k} className={cls}>{inline(h[2], k)}</div>);
      i++;
      continue;
    }
    if (l.trim().startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-+:?$/.test(c))) rows.push(cells);
        i++;
      }
      blocks.push(
        <div key={k} className="my-3 overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead><tr>{rows[0].map((c, j) => <th key={j} className="border-b border-border px-2 py-1.5 font-semibold text-ink">{inline(c, `${k}h${j}`)}</th>)}</tr></thead>
            <tbody>{rows.slice(1).map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j} className="border-b border-border-soft px-2 py-1.5 align-top text-muted">{inline(c, `${k}${ri}-${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*([-*]|\d+\.)\s+/, "");
        i++;
        while (i < lines.length && lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])) item += " " + lines[i++].trim();
        items.push(item);
      }
      const Tag = ordered ? "ol" : "ul";
      blocks.push(<Tag key={k} className={`my-2 ${ordered ? "list-decimal" : "list-disc"} space-y-1 pl-5 text-[13.5px] leading-relaxed text-muted`}>{items.map((it, j) => <li key={j}>{inline(it, `${k}${j}`)}</li>)}</Tag>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*[-*]\s|\s*\d+\.\s|\|)/.test(lines[i])) para.push(lines[i++].trim());
    blocks.push(<p key={k} className="my-2 text-[13.5px] leading-relaxed text-muted">{inline(para.join(" "), k)}</p>);
  }
  return <Fragment>{blocks}</Fragment>;
}
