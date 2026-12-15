import { notFound } from "next/navigation";
import { connection } from "next/server";
import { HandoffView } from "@/components/handoff/HandoffView";
import { requirePageUser } from "@/lib/auth";
import { isDemoMode } from "@/lib/config";
import { sampleReadback } from "@/lib/samples";
import { getHandoff, getProvider } from "@/lib/store";

export default async function HandoffPage({ params }: PageProps<"/handoffs/[id]">) {
  await connection();
  const user = await requirePageUser();
  const { id } = await params;
  const handoff = await getHandoff(id);
  if (!handoff) notFound();
  const formerProvider = !(await getProvider(handoff.provider.id));
  return <HandoffView initialHandoff={handoff} userId={user.id} isProvider={user.role === "provider"} formerProvider={formerProvider} demo={isDemoMode()} sampleReadback={await sampleReadback(handoff.sample)} />;
}
