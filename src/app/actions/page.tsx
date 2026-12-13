import { ActionItemsPage } from "@/components/ActionItemsPage";

export const dynamic = "force-dynamic";

// Action items from TechBrig calls (recaps in ishaan@techbrig.co).
export default async function Actions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  return <ActionItemsPage ws="techbrig" title="Action items" base="/actions" sp={await searchParams} />;
}
