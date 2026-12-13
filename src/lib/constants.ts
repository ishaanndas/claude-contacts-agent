// Shared by server and browser code; no Node imports here.
export const STATUSES = [
  { id: "new", label: "New" },
  { id: "in_campaign", label: "In campaign" },
  { id: "contacted", label: "Contacted" },
  { id: "replied", label: "Replied" },
  { id: "interested", label: "Interested" },
  { id: "meeting", label: "Meeting" },
  { id: "client", label: "Client" },
  { id: "later", label: "Later" },
  { id: "pass", label: "Pass" },
  { id: "bounced", label: "Bounced" },
  { id: "unsubscribed", label: "Do not contact" },
] as const;
export type Status = (typeof STATUSES)[number]["id"];
export const statusLabel = (s: string) => STATUSES.find((x) => x.id === s)?.label ?? s;

export const WHO = ["Founder", "Investor", "Operator", "Advisor", "Student", "Other"] as const;

export const campaignUrl = (id: string) => `https://app.instantly.ai/app/campaign/${id}/analytics`;
export const uniboxUrl = (email: string) => `https://app.instantly.ai/app/unibox?search=${encodeURIComponent(email)}`;
export const liUrl = (slug?: string | null) => (slug ? `https://www.linkedin.com/in/${slug}` : null);
