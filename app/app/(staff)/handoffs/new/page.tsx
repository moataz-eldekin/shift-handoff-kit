import { connection } from "next/server";
import { NewHandoffForm } from "@/components/handoff/NewHandoffForm";
import { PageHeading } from "@/components/ui/Card";
import unit from "@/config/unit.json";
import { requirePageUser } from "@/lib/auth";
import { listSamples } from "@/lib/samples";

export default async function NewHandoffPage() {
  await connection();
  await requirePageUser("provider");
  const samples = await listSamples();
  return (
    <div className="flex flex-col">
      <section className="mx-auto w-full max-w-[1200px] px-6 pt-10 pb-12">
        <PageHeading before="Add a" highlight="patient">
          Paste the day&apos;s chart, or start from a sample patient. Nothing goes to Sully until you press Write the handoff.
        </PageHeading>
      </section>
      <section className="bg-cream">
        <div className="mx-auto w-full max-w-[1200px] px-6 py-12">
          <NewHandoffForm samples={samples} handoffAt={unit.handoffAt} />
        </div>
      </section>
    </div>
  );
}
