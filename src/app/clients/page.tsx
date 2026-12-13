import { Page, PageHeader, GroupLabel } from "@/components/Page";
import { ClientsBoard } from "@/components/ClientsBoard";
import { clientsWithPeople } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default function ClientsPage() {
  const clients = clientsWithPeople();
  const active = clients.filter((c) => c.status === "active");
  const people = clients.reduce((n, c) => n + c.people.length, 0);
  return (
    <Page>
      <PageHeader title="Clients" summary={`${active.length} active · ${people} contacts`} />
      <div className="mt-6">
        <GroupLabel>Current clients and their people</GroupLabel>
        <ClientsBoard clients={clients} />
      </div>
    </Page>
  );
}
