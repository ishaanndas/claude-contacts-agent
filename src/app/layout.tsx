import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Instrument_Serif } from "next/font/google";
import { cookies } from "next/headers";
import { Suspense } from "react";
import { Sidebar } from "@/components/Sidebar";
import { PanelHost } from "@/components/PersonPanel";
import { appState, campaigns, followUps, viewCounts } from "@/lib/queries";
import { authEnabled, viewer } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { tagCounts, TAGS } from "@/lib/tags";
import { readyCount } from "@/lib/ready";
import { WORKSPACES, wsCounts } from "@/lib/workspace";
import { actionCounts } from "@/lib/meetings";
import "./globals.css";

const sans = Instrument_Sans({ variable: "--font-instrument-sans", subsets: ["latin"] });
const serif = Instrument_Serif({ variable: "--font-instrument-serif", weight: "400", subsets: ["latin"] });

export const metadata: Metadata = { title: "TechBrig Contacts" };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const body = await shell(children);
  if (!authEnabled) return body;
  const { ClerkProvider } = await import("@clerk/nextjs");
  return <ClerkProvider>{body}</ClerkProvider>;
}

async function shell(children: React.ReactNode) {
  const v = await viewer();
  const saved = (await cookies()).get("theme")?.value;
  const theme = saved === "light" || saved === "dark" ? saved : "system";
  let account: React.ReactNode = null;
  if (authEnabled) {
    const { UserButton } = await import("@clerk/nextjs");
    account = <UserButton />;
  }
  return (
    <html lang="en" className={`${sans.variable} ${serif.variable}`} data-theme={theme === "system" ? undefined : theme}>
      <body>
        {v ? (
          <>
            <Suspense>
              <Sidebar counts={sidebarCounts()} ws={{ ...Object.fromEntries(WORKSPACES.filter((w) => w.id !== "techbrig").map((w) => [w.id, { ...wsCounts(getDb(), w.id), actions: w.actions ? actionCounts(getDb(), w.id as "client").mine : 0 }])), techbrig: { actions: actionCounts(getDb(), "techbrig").mine } }} syncedAt={appState("instantly_synced_at")} theme={theme} account={account} />
            </Suspense>
            <main className="md:pl-60">{children}</main>
            <Suspense>
              <PanelHost />
            </Suspense>
          </>
        ) : authEnabled ? (
          children
        ) : null}
      </body>
    </html>
  );
}

function sidebarCounts() {
  const c = viewCounts();
  const f = followUps();
  const tc = tagCounts(getDb());
  return {
    ready: readyCount(getDb()),
    follow: f.waiting.length + f.nudge.length,
    waiting: c.waiting,
    replied: c.replied,
    all: c.all,
    campaigns: campaigns().filter((x) => x.status === 1).length,
    tags: TAGS.map((t) => ({ id: t.id, label: t.label, n: tc[t.id] ?? 0 })),
  };
}
