import Link from "next/link";
import { connection } from "next/server";
import { ArrowRight, BedDouble, Download, Printer } from "lucide-react";
import { SeverityBadge } from "@/components/handoff/SeverityBadge";
import { Badge } from "@/components/ui/Badge";
import { ButtonLink, buttonClass } from "@/components/ui/Button";
import { PageHeading } from "@/components/ui/Card";
import unit from "@/config/unit.json";
import { requirePageUser } from "@/lib/auth";
import { contentOf, dueLabel, handoffStatus, levelOf, STATUS_LABELS, unitOrder } from "@/lib/format";
import { listHandoffs } from "@/lib/store";
import type { Handoff } from "@/lib/types";

export default async function UnitPage() {
  await connection();
  const user = await requirePageUser();
  const isProvider = user.role === "provider";
  const list = (await listHandoffs()).sort(unitOrder);
  const status = (h: Handoff) => handoffStatus(h);
  const count = (f: (h: Handoff) => boolean) => list.filter(f).length;
  // Everything with a time, across the unit, in the order it comes due.
  const due = list
    .flatMap((h) => (contentOf(h)?.actions ?? []).filter((a) => a.due).map((a) => ({ h, a, key: `${h.date}${a.dueDay === "tomorrow" ? 1 : 0}${a.due}` })))
    .sort((x, y) => x.key.localeCompare(y.key));

  return (
    <div className="flex flex-col">
      <section className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-6 pt-10 pb-12 md:flex-row md:items-end md:justify-between">
        <PageHeading before={unit.unit} highlight="shift handoff">
          Text to JSON reads every note. Plain code keeps the newest word on each item and scores how sick each patient is. Sully M1 writes the I-PASS handoff, and plain code checks that no open item is missing and no number, medicine or plan is made up. The clinician going home signs; the one taking over reads it back.
        </PageHeading>
        {isProvider ? <ButtonLink href="/handoffs/new">Add a patient</ButtonLink> : null}
      </section>

      <section className="bg-cream">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-10 px-6 py-12">
          {list.length === 0 ? (
            <EmptyState isProvider={isProvider} />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
                <Stat label="Unstable" value={count((h) => levelOf(h) === "unstable")} strong />
                <Stat label="Watcher" value={count((h) => levelOf(h) === "watcher")} />
                <Stat label="To sign" value={count((h) => ["new", "review", "working", "error"].includes(status(h)))} />
                <Stat label="Waiting for read-back" value={count((h) => status(h) === "signed")} />
                <Stat label="Accepted" value={count((h) => status(h) === "accepted")} />
              </div>

              <div className="grid items-start gap-6 lg:grid-cols-[1.7fr_1fr]">
                <section aria-label="Patients, sickest first" className="flex flex-col gap-3">
                  <h2 className="text-[24px] font-medium tracking-[-0.02em]">
                    Sickest first <span className="text-graphite">· {list.length}</span>
                  </h2>
                  <ul className="flex flex-col gap-2">
                    {list.map((h) => {
                      const level = levelOf(h);
                      const c = contentOf(h);
                      return (
                        <li key={h.id}>
                          <Link href={`/handoffs/${h.id}`} className="grid gap-3 rounded-[16px] border border-fog bg-paper p-5 hover:border-silver md:grid-cols-[96px_1fr_auto] md:items-center">
                            <span>{level ? <SeverityBadge level={level} /> : <Badge tone="outline">Not read</Badge>}</span>
                            <span className="flex min-w-0 flex-col gap-1">
                              <span className="flex flex-wrap items-baseline gap-x-2">
                                <span className="text-[16px] font-medium">
                                  {h.patient.room} {h.patient.name}
                                </span>
                                <span className="text-[14px] text-graphite">{h.patient.reason}</span>
                              </span>
                              <span className="flex flex-wrap gap-1.5">
                                <Badge tone={status(h) === "accepted" ? "sky" : "outline"}>{STATUS_LABELS[status(h)]}</Badge>
                                {h.read ? <Badge tone="outline">{h.read.codeStatus?.text ?? "No code status"}</Badge> : null}
                                {c ? <Badge tone="outline">{c.actions.length} to do</Badge> : null}
                                {h.read?.flags.length && !h.signed ? <Badge>{h.read.flags.length} to check</Badge> : null}
                                {h.read && !h.accepted && (h.signed ? h.signed.failed?.length : !h.read.draft.passed) ? <Badge>Failed a check</Badge> : null}
                              </span>
                            </span>
                            <ArrowRight aria-hidden className="hidden h-4 w-4 text-graphite md:block" strokeWidth={1.5} />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </section>

                <section aria-label="Coming up" className="flex flex-col gap-3 rounded-[16px] border border-fog bg-paper p-6">
                  <h2 className="text-[20px] font-medium">Coming up, across the unit</h2>
                  {due.length ? (
                    <ol className="flex flex-col divide-y divide-fog text-[14px]">
                      {due.map(({ h, a }, i) => (
                        <li key={i} className="grid grid-cols-[112px_1fr] gap-3 py-2">
                          <span className="font-medium">{dueLabel(a)}</span>
                          <Link href={`/handoffs/${h.id}`} className="underline-offset-4 hover:underline">
                            <span className="text-graphite">{h.patient.room}</span> {a.text}
                          </Link>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="text-[14px] text-graphite">Nothing with a time yet.</p>
                  )}
                </section>
              </div>

              <div className="flex flex-wrap gap-2">
                <Link href="/sheet" className={buttonClass("secondary", "sm")}>
                  <Printer aria-hidden className="h-4 w-4" strokeWidth={1.5} />
                  Unit sheet to print
                </Link>
                {list.some((h) => h.read) ? (
                  <a href="/api/handoffs/export" download className={buttonClass("secondary", "sm")}>
                    <Download aria-hidden className="h-4 w-4" strokeWidth={1.5} />
                    Download the audit CSV
                  </a>
                ) : null}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={`flex flex-col gap-1 rounded-[16px] border bg-paper p-5 ${strong && value ? "border-ink" : "border-fog"}`}>
      <span className="text-[14px] text-graphite">{label}</span>
      <span className="text-[28px] font-medium">{value}</span>
    </div>
  );
}

function EmptyState({ isProvider }: { isProvider: boolean }) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-[16px] border border-fog bg-paper p-8">
      <BedDouble aria-hidden className="h-6 w-6" strokeWidth={1.5} />
      <h2 className="text-[24px] font-medium">No patients yet</h2>
      <p className="max-w-xl text-graphite">
        {isProvider ? "Add a patient's chart for the day, or start from the 8 samples: a code status changed at midday, an old NPO line copied into a later note, a task already done, another patient's line in the wrong chart." : "Providers add patients from their own login."}
      </p>
      {isProvider ? <ButtonLink href="/handoffs/new">Add a patient</ButtonLink> : null}
    </div>
  );
}
