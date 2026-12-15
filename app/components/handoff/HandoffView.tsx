"use client";

import { CircleAlert, LoaderCircle, Play, RotateCcw, Trash2, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Badge, DemoBadge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorNotice } from "@/components/ui/ErrorNotice";
import { api, asAppError, postJson } from "@/lib/client";
import { formatDate, formatDay, handoffStatus, STATUS_LABELS } from "@/lib/format";
import { FLAG_LABELS, KIND_LABELS, SEVERITY_LABELS } from "@/lib/labels";
import type { AppError, ChartLine, Fact, Flag, Handoff, Read } from "@/lib/types";
import { ApiCallsPanel } from "./ApiCallsPanel";
import { IpassCard, SignedCard } from "./IpassCard";
import { ReadbackCard } from "./ReadbackCard";
import { SeverityBadge } from "./SeverityBadge";

type HandoffResponse = { handoff: Handoff };
const TEXT_TO_JSON_PRICE = 0.05;

export function HandoffView({ initialHandoff, userId, isProvider, formerProvider, demo, sampleReadback }: { initialHandoff: Handoff; userId: string; isProvider: boolean; formerProvider: boolean; demo: boolean; sampleReadback?: string }) {
  const router = useRouter();
  const [h, setH] = useState(initialHandoff);
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);
  const [lit, setLit] = useState<string[]>([]);
  const [checked, setChecked] = useState<string[]>(initialHandoff.signed?.flagsChecked ?? []);

  const owner = h.provider.id === userId;
  const running = h.run.status === "running";
  const read = h.run.status === "done" ? h.read : undefined;
  const status = handoffStatus(h);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(async () => {
      try {
        setH((await api<HandoffResponse>(`/api/handoffs/${h.id}`)).handoff);
      } catch {
        // keep the last known state
      }
    }, 1500);
    return () => clearInterval(t);
  }, [running, h.id]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(asAppError(err));
    } finally {
      setBusy(false);
    }
  }
  const write = () =>
    act(async () => {
      setChecked([]);
      setH((await postJson<HandoffResponse>(`/api/handoffs/${h.id}/write`, {})).handoff);
    });
  const remove = () =>
    act(async () => {
      if (!window.confirm("Delete this patient's handoff and its log? This cannot be undone.")) return;
      await api(`/api/handoffs/${h.id}`, { method: "DELETE" });
      router.push("/");
      router.refresh();
    });
  const undo = () => act(async () => setH((await postJson<HandoffResponse>(`/api/handoffs/${h.id}/sign`, { undo: true })).handoff));

  const calls = h.calls.filter((c) => !c.demo);
  const ok = calls.filter((c) => c.ok);
  const t2j = ok.filter((c) => c.path.includes("text-to-json")).length;
  const m1 = ok.filter((c) => c.path.includes("chat")).length;
  const spent = t2j * TEXT_TO_JSON_PRICE + ok.reduce((n, c) => n + (c.usage ? (c.usage.promptTokens * 1.5 + c.usage.completionTokens * 4.6) / 1_000_000 : 0), 0);

  return (
    <div className="flex flex-col">
      <section className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 px-6 pt-10 pb-10">
        <p className="text-[14px] text-graphite">
          Room {h.patient.room} · {h.patient.reason} · {h.sourceName}
        </p>
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <h1 className="font-serif text-[40px] leading-[1.1] tracking-[-0.03em] md:text-[48px]">
            {owner ? "Hand over" : isProvider && h.signed && !h.accepted ? "Take over" : "Handoff for"} <span className="text-sky">{h.patient.name}</span>
          </h1>
          {owner ? (
            <Button variant="secondary" size="sm" onClick={remove} disabled={busy || running}>
              <Trash2 aria-hidden className="h-4 w-4" strokeWidth={1.5} />
              Delete
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {read ? <SeverityBadge level={h.signed?.severity ?? read.severity.level} /> : null}
          <Badge tone={status === "accepted" ? "sky" : "outline"}>{STATUS_LABELS[status]}</Badge>
          {h.patient.age !== undefined ? <Badge tone="outline">Age {h.patient.age}</Badge> : null}
          {h.patient.sex ? <Badge tone="outline" className="capitalize">{h.patient.sex}</Badge> : null}
          <Badge tone="outline">
            Handoff {formatDay(h.date)}, {h.handoffAt}
          </Badge>
          <Badge tone="outline">From {h.provider.name}</Badge>
          {h.accepted ? <Badge tone="outline">To {h.accepted.by}</Badge> : null}
          {formerProvider ? <Badge>Former provider</Badge> : null}
          {owner || (isProvider && h.signed) ? null : <Badge tone="outline">Read only</Badge>}
          {h.demo ? <DemoBadge /> : null}
        </div>
      </section>

      <section className="bg-cream">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-6 py-10">
          {owner && !read && !running ? (
            <div className="flex flex-col gap-4 rounded-[16px] border border-ink bg-paper p-6 md:flex-row md:items-center md:justify-between">
              <div className="flex max-w-3xl flex-col gap-1">
                <h2 className="text-[20px] font-medium">Write the handoff</h2>
                <p className="text-[14px] text-graphite">Text to JSON reads every problem, task, pending result, if/then plan and code status in the chart. Plain code keeps the newest entry, drops what is done and scores the vital signs. M1 writes the handoff, and plain code checks that no open item is missing and no number, medicine or plan is made up.</p>
              </div>
              <div className="flex flex-col gap-1 md:items-end">
                <Button onClick={write} disabled={busy}>
                  {h.run.status === "error" ? <RotateCcw aria-hidden className="h-4 w-4" strokeWidth={1.5} /> : <Play aria-hidden className="h-4 w-4" strokeWidth={1.5} />}
                  {h.run.status === "error" ? "Try again" : "Write the handoff"}
                </Button>
                <span className="text-[12px] text-graphite">{h.demo ? "Demo mode: nothing is sent." : h.read ? "Already read: only M1 is paid." : "About $0.06: one Text to JSON request and one or two M1 calls."}</span>
              </div>
            </div>
          ) : null}
          {!owner && !read && !running ? <p className="rounded-[16px] border border-fog bg-paper p-6 text-graphite">{h.provider.name} has not written this handoff yet.</p> : null}

          {running ? (
            <div role="status" className="flex items-center gap-3 rounded-[16px] border border-fog bg-paper p-6">
              <LoaderCircle aria-hidden className="h-5 w-5 animate-spin" strokeWidth={1.5} />
              <div className="flex flex-col">
                <span className="font-medium">{h.run.progress ?? "Working"}...</span>
                <span className="text-[14px] text-graphite">Usually 6 to 12 seconds.</span>
              </div>
            </div>
          ) : null}
          {h.run.status === "error" && h.run.error ? <ErrorNotice error={h.run.error} /> : null}
          {error ? <ErrorNotice error={error} /> : null}

          <div className="grid items-start gap-6 lg:grid-cols-[1.2fr_1fr]">
            <div className="flex min-w-0 flex-col gap-6">
              {read && h.signed && !owner ? (
                <ReadbackCard h={h} read={read} canAccept={isProvider} sampleReadback={sampleReadback} onAccepted={setH} />
              ) : null}
              {read && h.accepted && owner ? <ReadbackCard h={h} read={read} canAccept={false} onAccepted={setH} /> : null}
              {read && h.signed ? (
                <SignedCard h={h} read={read} onLight={setLit}>
                  {owner && !h.accepted ? (
                    <Button variant="secondary" size="sm" onClick={undo} disabled={busy}>
                      <Undo2 aria-hidden className="h-4 w-4" strokeWidth={1.5} />
                      Take back the signature
                    </Button>
                  ) : null}
                </SignedCard>
              ) : null}
              {read && !h.signed ? (
                <>
                  {read.flags.length ? <FlagsCard flags={read.flags} checked={checked} readOnly={!owner} onCheck={setChecked} onLight={setLit} /> : null}
                  <IpassCard key={read.at} h={h} read={read} readOnly={!owner} flagsLeft={read.flags.filter((f) => !checked.includes(f.id)).length} checked={checked} onSigned={setH} onLight={setLit} />
                </>
              ) : null}
              {read ? <SeverityCard read={read} onLight={setLit} /> : null}
            </div>
            <div className="flex min-w-0 flex-col gap-6 lg:sticky lg:top-4">
              <ChartPane chart={h.chart} lit={lit} read={read} onClear={() => setLit([])} />
            </div>
          </div>

          {read ? <FactsCard facts={read.facts} onLight={setLit} /> : null}
          <LogCard h={h} />
          <ApiCallsPanel calls={h.calls} />
          {calls.length ? (
            <p className="text-[14px] text-graphite">
              {t2j} Text to JSON request{t2j === 1 ? "" : "s"} · {m1} M1 call{m1 === 1 ? "" : "s"} · about ${spent.toFixed(3)} at list prices
            </p>
          ) : null}
          {demo && !h.sample ? <p className="text-[14px] text-graphite">Demo mode only replays the sample patients. Add your Sully keys to use your own charts.</p> : null}
        </div>
      </section>
    </div>
  );
}

/** Line ids that light up the chart when pressed. */
export function Cites({ ids, onLight }: { ids: string[]; onLight: (ids: string[]) => void }) {
  if (!ids.length) return null;
  return (
    <button type="button" onClick={() => onLight(ids)} title="Show these lines in the chart" className="rounded-[4px] bg-cream px-1.5 font-mono text-[12px] text-graphite hover:bg-sky/40 hover:text-ink">
      {ids.join(", ")}
    </button>
  );
}

function FlagsCard({ flags, checked, readOnly, onCheck, onLight }: { flags: Flag[]; checked: string[]; readOnly: boolean; onCheck: (ids: string[]) => void; onLight: (ids: string[]) => void }) {
  return (
    <div className="flex flex-col gap-4 rounded-[16px] border border-ink bg-paper p-6 md:p-8">
      <div className="flex flex-col gap-1">
        <h2 className="flex items-center gap-2 text-[20px] font-medium">
          <CircleAlert aria-hidden className="h-5 w-5" strokeWidth={1.5} /> Check before you sign
        </h2>
        <p className="text-[14px] text-graphite">Places where the chart disagrees with itself or leaves a gap.{readOnly ? "" : " Tick each one once you have checked it."}</p>
      </div>
      <ul className="flex flex-col gap-2">
        {flags.map((f) => (
          <li key={f.id} className={`flex items-start gap-3 rounded-[12px] p-3 text-[15px] ${checked.includes(f.id) ? "bg-cream" : "bg-sky/20"}`}>
            <input
              id={`flag-${f.id}`}
              type="checkbox"
              checked={checked.includes(f.id)}
              disabled={readOnly}
              onChange={(e) => onCheck(e.target.checked ? [...checked, f.id] : checked.filter((x) => x !== f.id))}
              className="mt-1 h-4 w-4 accent-ink"
            />
            <div className="flex flex-col gap-1">
              <label htmlFor={`flag-${f.id}`}>
                <span className="font-medium">{FLAG_LABELS[f.kind]}.</span> {f.text}
              </label>
              <span>
                <Cites ids={f.lines} onLight={onLight} />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SeverityCard({ read, onLight }: { read: Read; onLight: (ids: string[]) => void }) {
  const s = read.severity;
  return (
    <div className="flex flex-col gap-4 rounded-[16px] border border-fog bg-paper p-6 md:p-8">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-[20px] font-medium">Why {SEVERITY_LABELS[s.level].toLowerCase()}</h2>
        {s.m1 && s.m1 !== s.plain ? (
          <span className="text-[14px] text-graphite">
            Plain code said {SEVERITY_LABELS[s.plain].toLowerCase()}; M1 said {SEVERITY_LABELS[s.m1].toLowerCase()}
            {s.level === s.plain ? ", which is lower, so plain code stands" : ""}.
          </span>
        ) : null}
      </div>
      {s.reasons.length ? (
        <ul className="flex flex-col gap-1.5 text-[14px]">
          {s.reasons.map((r, i) => (
            <li key={i} className="flex flex-wrap items-baseline gap-2">
              <Cites ids={r.lines} onLight={onLight} />
              <span>{r.text}</span>
              <span className="text-graphite">
                ({SEVERITY_LABELS[r.level].toLowerCase()}, {r.source === "rule" ? "plain code" : "M1"})
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[14px] text-graphite">No rule matched{s.m1 ? ", and M1 agreed" : ""}.</p>
      )}
      {s.score ? (
        <div className="flex flex-col gap-2">
          <p className="text-[14px]">
            <span className="font-medium">Early-warning score {s.score.total}</span> at {s.score.time} (NEWS2 bands){s.earlier ? `, ${s.earlier.total} at ${s.earlier.time}` : ""}
          </p>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[14px] md:grid-cols-3">
            {s.score.parts.map((p) => (
              <div key={p.name} className="flex justify-between gap-2 border-b border-fog py-1">
                <dt className="text-graphite">
                  {p.name} {p.value}
                  {p.time ? ` (${p.time})` : ""}
                </dt>
                <dd className={p.points ? "font-medium" : "text-graphite"}>{p.points}</dd>
              </div>
            ))}
          </dl>
          {s.score.missing.length ? <p className="text-[12px] text-graphite">Not recorded, so not scored: {s.score.missing.join(", ")}.</p> : null}
        </div>
      ) : (
        <p className="text-[14px] text-graphite">No vital signs with a time in the chart, so there is no score.</p>
      )}
    </div>
  );
}

function ChartPane({ chart, lit, read, onClear }: { chart: ChartLine[]; lit: string[]; read?: Read; onClear: () => void }) {
  const on = new Set(lit);
  const other = new Set(read?.facts.filter((f) => f.state === "excluded").map((f) => f.line).concat(read.flags.filter((f) => f.kind === "other_patient").flatMap((f) => f.lines)) ?? []);
  useEffect(() => {
    if (lit[0]) document.getElementById(`line-${lit[0]}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [lit]);
  return (
    <div className="flex flex-col gap-3 rounded-[16px] border border-fog bg-paper p-6 md:p-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[20px] font-medium">Today&apos;s chart</h2>
        {lit.length ? (
          <button type="button" onClick={onClear} className="text-[12px] text-graphite underline-offset-4 hover:underline">
            Clear highlights
          </button>
        ) : (
          <span className="text-[12px] text-graphite">Press a C number to see its line</span>
        )}
      </div>
      <ol className="flex max-h-[72vh] flex-col gap-0.5 overflow-y-auto pr-1">
        {chart.map((l) =>
          l.heading ? (
            <li key={l.id} className={l.note ? "pt-3 text-[14px] font-medium" : "pt-4 text-[12px] font-medium tracking-[0.02em] text-graphite uppercase first:pt-0"}>
              {l.time ? <span className="mr-2 font-mono text-[12px] text-graphite">{l.time}</span> : null}
              {l.text}
            </li>
          ) : (
            <li key={l.id} id={`line-${l.id}`} className={`grid grid-cols-[34px_44px_1fr] gap-2 rounded-[8px] px-2 py-0.5 text-[14px] ${on.has(l.id) ? "bg-sky/40" : ""}`}>
              <span className="font-mono text-[12px] leading-6 text-graphite">{l.id}</span>
              <span className="font-mono text-[12px] leading-6 text-graphite">{l.note ? "" : l.time}</span>
              <span>
                {l.text}
                {l.copiedFrom ? <span className="text-graphite"> (copied from {l.copiedFrom})</span> : null}
                {other.has(l.id) ? <span className="font-medium"> (another patient)</span> : null}
              </span>
            </li>
          ),
        )}
      </ol>
    </div>
  );
}

const STATE: Record<Fact["state"], string> = { open: "In the handoff", done: "Done", superseded: "Replaced", excluded: "Another patient" };

function FactsCard({ facts, onLight }: { facts: Fact[]; onLight: (ids: string[]) => void }) {
  return (
    <details className="rounded-[16px] border border-fog bg-paper p-6 md:px-10">
      <summary className="cursor-pointer text-[18px] font-medium">What Text to JSON read, and what plain code kept · {facts.length}</summary>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-[14px]">
          <thead className="text-[12px] text-graphite uppercase">
            <tr>
              {["", "Kind", "Fact", "Line", "Now"].map((x) => (
                <th key={x} className="py-2 pr-4 font-medium">{x}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {facts.map((f) => (
              <tr key={f.id} className={`border-t border-fog align-top ${f.state === "open" ? "" : "text-graphite"}`}>
                <td className="py-2 pr-4 font-mono text-[12px] leading-6">{f.id}</td>
                <td className="py-2 pr-4 whitespace-nowrap">{KIND_LABELS[f.kind]}</td>
                <td className="py-2 pr-4">
                  {f.text}
                  {f.due && f.kind === "task" ? ` (${f.due})` : ""}
                </td>
                <td className="py-2 pr-4">
                  <Cites ids={[f.line, ...f.also]} onLight={onLight} />
                </td>
                <td className="py-2 whitespace-nowrap">
                  {f.state === "open" && (f.kind === "allergy" || f.kind === "code") ? "Shown by the app" : f.state === "open" && f.kind === "medicine" && f.action !== "hold" && f.action !== "stop" ? "Current" : STATE[f.state]}
                  {f.by && f.by !== f.line ? ` by ${f.by}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function LogCard({ h }: { h: Handoff }) {
  return (
    <details className="rounded-[16px] border border-fog bg-paper p-6 md:px-10">
      <summary className="cursor-pointer text-[18px] font-medium">Audit log · {h.log.length}</summary>
      <ol className="mt-4 flex flex-col gap-1.5 text-[14px]">
        {h.log.map((e, i) => (
          <li key={i} className="grid gap-1 md:grid-cols-[200px_160px_1fr]">
            <time dateTime={e.at} className="text-graphite" suppressHydrationWarning>
              {formatDate(e.at)}
            </time>
            <span className="text-graphite">{e.by}</span>
            <span>{e.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
