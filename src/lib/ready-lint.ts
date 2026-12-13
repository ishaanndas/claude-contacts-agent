// Shared by the server and the Ready page, so a draft is checked as it is typed.
// Ishaan's rules for anything sent. Any flag blocks the send until the text is fixed.
export function lint(text: string, signer: string, theirs: string[] = []): string[] {
  const f: string[] = [];
  const t = text || "";
  if (!t.trim()) return ["Empty draft"];
  if (/[—–]/.test(t)) f.push("Has an em or en dash");
  if (/\s-\s/.test(t)) f.push("Has a spaced hyphen used as a dash");
  // Lowercase or sentence-case only, so a company called "WE Capital" passes.
  if (signer === "Ishaan" && /\b([Ww]e|[Ww]e're|[Ww]e've|[Ww]e'll|[Ww]e'd|[Oo]ur|[Oo]urs|[Oo]urselves)\b/.test(t.replace(/https?:\/\/\S+/g, "").replace(/[’]/g, "'"))) f.push(`Says "we" or "our" but Ishaan signs`);
  if (/nothing to sign/i.test(t)) f.push(`Says "nothing to sign"`);
  if (/^\s*(hi[^,\n]*,\s*)?(fair|good|great) question/i.test(t)) f.push(`Opens with "Fair/Good question"`);
  if (/\{|\}|undefined|\bnull\b|NaN/.test(t)) f.push("Has an unfilled placeholder");
  if (/\[[^\]\n]{1,40}\]/.test(t)) f.push("Has a [placeholder] to fill in");
  // Never quote their own words back: no run of seven words from what they wrote.
  const words = (x: string) => x.toLowerCase().replace(/https?:\/\/\S+/g, " ").match(/[a-z0-9']+/g) ?? [];
  const mine = ` ${words(t).join(" ")} `;
  for (const th of theirs) {
    const w = words(th);
    for (let i = 0; i + 7 <= w.length; i++) {
      const run = w.slice(i, i + 7).join(" ");
      if (mine.includes(` ${run} `)) {
        f.push(`Repeats their own words ("${run}")`);
        return f;
      }
    }
  }
  return f;
}

