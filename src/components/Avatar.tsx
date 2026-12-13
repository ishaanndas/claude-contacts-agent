"use client";

import { useState } from "react";

// Luma's image CDN resizes on the fly; the originals can be several megabytes.
const sized = (url: string, px: number) =>
  url.startsWith("https://images.lumacdn.com/") && !url.includes("/cdn-cgi/")
    ? url.replace("https://images.lumacdn.com/", `https://images.lumacdn.com/cdn-cgi/image/format=auto,fit=cover,dpr=2,quality=75,width=${px},height=${px}/`)
    : url;

const initials = (name: string) =>
  name
    .replace(/\(.*?\)/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

export function Avatar({ name, url, size = 36 }: { name: string; url?: string | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.38) };
  if (url && !broken)
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={sized(url, size)} alt="" loading="lazy" onError={() => setBroken(true)} style={style} className="shrink-0 rounded-full border border-border-soft bg-canvas object-cover" />;
  return (
    <span aria-hidden style={style} className="flex shrink-0 select-none items-center justify-center rounded-full bg-primary-soft font-semibold text-ink">
      {initials(name) || "?"}
    </span>
  );
}
