"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { btn } from "./Page";

// "I talked to them today": moves the check-in clock for one stakeholder.
export function WsTouchButton({ ws, personKey }: { ws: string; personKey: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={btn}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await fetch(`/api/ws/${ws}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "touch", key: personKey, what: "Talked today" }) });
        setBusy(false);
        router.refresh();
      }}>
      Talked today
    </button>
  );
}
