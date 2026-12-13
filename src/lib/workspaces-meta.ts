// Workspace names and labels, with no database imports so client components can use them.
export const WORKSPACES = [
  { id: "techbrig", label: "TechBrig", home: "/ready", heading: "", people: "", docs: "", actions: true },
  { id: "client", label: "Client", home: "/w/client", heading: "Client's projects", people: "Stakeholders", docs: "Projects", actions: true },
  { id: "events", label: "Events", home: "/w/events", heading: "Events", people: "Sponsors & venues", docs: "Playbook", actions: false },
] as const;
export const wsMeta = (id: string) => WORKSPACES.find((w) => w.id === id)!;
