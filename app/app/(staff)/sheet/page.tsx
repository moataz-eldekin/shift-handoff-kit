import { connection } from "next/server";
import { PrintButton } from "@/components/handoff/PrintButton";
import unit from "@/config/unit.json";
import { requirePageUser } from "@/lib/auth";
import { codeDetail, contentOf, dueLabel, formatDay, levelOf, planLabel, SEVERITY_LABELS, unitOrder } from "@/lib/format";
import { listHandoffs } from "@/lib/store";

/** The unit on paper: one row per patient, sickest first. Unsigned rows say so. */
export default async function SheetPage() {
  await connection();
  await requirePageUser();
  const all = (await listHandoffs()).sort(unitOrder);
  const list = all.filter((h) => h.read);
  const left = all.filter((h) => !h.read);
  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4 px-6 py-8 print:max-w-none print:px-0 print:py-0">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-[32px] leading-tight tracking-[-0.03em] print:text-[20px]">
            {unit.unit} handoff{list[0] ? `, ${formatDay(list[0].date)}, ${list[0].handoffAt}` : ""}
          </h1>
          <p className="text-[14px] text-graphite print:text-[10px]">
            {unit.hospital}. {list.length} {list.length === 1 ? "patient" : "patients"}, sickest first.{left.length ? ` NOT ON THIS SHEET YET: ${left.map((h) => `${h.patient.room} ${h.patient.name}`).join(", ")}.` : ""} Rapid response: {unit.rapidResponse}.
          </p>
        </div>
        <span className="print:hidden">
          <PrintButton />
        </span>
      </div>
      {list.length === 0 ? <p className="text-graphite">No handoff has been written yet.</p> : null}
      {list.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] border-collapse text-left align-top text-[13px] leading-snug print:min-w-0 print:text-[9px]">
            <thead>
              <tr className="border-b border-ink text-[12px] print:text-[9px]">
                {["Patient", "Summary", "To do", "If this, then that"].map((x) => (
                  <th key={x} className="py-2 pr-4 font-medium">{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((h) => {
                const c = contentOf(h)!;
                const level = levelOf(h)!;
                return (
                  <tr key={h.id} className="break-inside-avoid border-b border-fog align-top">
                    <td className="w-[17%] py-3 pr-4 print:py-1.5">
                      <span className="block text-[15px] font-medium print:text-[10px]">
                        {h.patient.room} {h.patient.name}
                      </span>
                      <span className="block text-graphite">
                        {[h.patient.age, h.patient.sex].filter(Boolean).join(", ")}
                      </span>
                      <span className={`mt-1 inline-block ${level === "stable" ? "" : "font-semibold"}`}>{level === "unstable" ? "UNSTABLE" : SEVERITY_LABELS[level]}</span>
                      <span className="block">{h.read!.codeStatus?.text ?? "Code status not written"}{codeDetail(h.read!.codeStatus) ? ` ("${codeDetail(h.read!.codeStatus)}")` : ""}</span>
                      <span className="block">Allergies: {h.read!.allergies.length ? h.read!.allergies.map((a) => (/^none/i.test(a.text) ? "none known" : a.text)).join(", ") : "not written"}</span>
                      {h.read!.oxygenTarget ? <span className="block">Target {h.read!.oxygenTarget.text}</span> : null}
                      {h.read!.severity.score ? <span className="block">Early-warning score {h.read!.severity.score.total} at {h.read!.severity.score.time}</span> : null}
                      {(h.signed ? h.signed.failed?.length : !h.read!.draft.passed) ? <span className="block font-semibold">FAILED A CHECK: ask {h.signed?.by ?? h.provider.name}</span> : null}
                      <span className="block text-graphite">{h.accepted ? `Accepted by ${h.accepted.by}` : h.signed ? `Signed by ${h.signed.by}` : "NOT SIGNED"}</span>
                    </td>
                    <td className="w-[29%] py-3 pr-4 print:py-1.5">{c.summary.map((x) => x.text).join(" ")}</td>
                    <td className="w-[27%] py-3 pr-4 print:py-1.5">
                      <ul className="flex flex-col gap-1">
                        {c.actions.map((a, i) => (
                          <li key={i} className="flex gap-1.5">
                            <span aria-hidden className="mt-[3px] inline-block h-3 w-3 shrink-0 border border-ink print:h-2 print:w-2" />
                            <span>
                              <span className="font-medium">{dueLabel(a)}:</span> {a.text}
                              {a.owner ? ` (${a.owner})` : ""}
                            </span>
                          </li>
                        ))}
                        {c.actions.length ? null : <li>{h.signed?.leftOut.length ? "No actions on the list." : "Nothing to do overnight."}</li>}
                        {h.signed?.leftOut.length ? <li className="text-graphite">Left out on purpose by {h.signed.by}: {h.signed.leftOut.join("; ")}.</li> : null}
                      </ul>
                    </td>
                    <td className="py-3 print:py-1.5">
                      <ul className="flex flex-col gap-1">
                        {c.watch.map((w, i) => (
                          <li key={i}>
                            <span className="font-medium">{planLabel(w)}:</span> {w.then}
                          </li>
                        ))}
                        {c.watch.length ? null : <li className="text-graphite">No plan in the chart.</li>}
                      </ul>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
