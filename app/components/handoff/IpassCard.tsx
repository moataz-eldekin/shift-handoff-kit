"use client";

import { Check, PenLine, Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorNotice } from "@/components/ui/ErrorNotice";
import { Input, Select, Textarea } from "@/components/ui/Field";
import { asAppError, ClientError, postJson } from "@/lib/client";
import { missingFacts, newInEdit } from "@/lib/carry";
import { codeDetail, dueLabel, formatDate, planLabel } from "@/lib/format";
import { SEVERITY_LABELS } from "@/lib/labels";
import type { ActionItem, AppError, CheckResult, Handoff, HandoffContent, Read, Severity, WatchItem } from "@/lib/types";
import { Cites } from "./HandoffView";
import { SeverityBadge } from "./SeverityBadge";

/** One I-PASS letter with its title and content. */
export function Letter({ letter, title, hint, children }: { letter: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="grid gap-3 border-t border-fog pt-5 md:grid-cols-[44px_1fr]">
      <span aria-hidden className="font-serif text-[40px] leading-none text-sky">
        {letter}
      </span>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h3 className="text-[16px] font-medium">{title}</h3>
          {hint ? <span className="text-[12px] text-graphite">{hint}</span> : null}
        </div>
        {children}
      </div>
    </section>
  );
}

/** Code status, allergies, the oxygen target and the score come straight from the chart: no model writes them. */
export function FromChart({ read, onLight }: { read: Read; onLight: (ids: string[]) => void }) {
  return (
    <dl className="grid gap-3 rounded-[12px] bg-cream p-4 text-[15px] sm:grid-cols-2">
      <div className="flex flex-col gap-0.5">
        <dt className="text-[12px] text-graphite">Code status</dt>
        <dd className="flex flex-wrap items-center gap-2 font-medium">
          {read.codeStatus?.text ?? "Not written in the chart"}
          {read.codeStatus ? <Cites ids={[read.codeStatus.line]} onLight={onLight} /> : null}
        </dd>
        {codeDetail(read.codeStatus) ? <dd className="text-[14px]">&quot;{codeDetail(read.codeStatus)}&quot;</dd> : null}
      </div>
      <div className="flex flex-col gap-0.5">
        <dt className="text-[12px] text-graphite">Allergies</dt>
        <dd className="flex flex-wrap items-center gap-2 font-medium">
          {read.allergies.length ? read.allergies.map((a) => (/^none/i.test(a.text) ? "None known" : a.text)).join(", ") : "Not written in the chart"}
          <Cites ids={read.allergies.map((a) => a.line)} onLight={onLight} />
        </dd>
      </div>
      {read.oxygenTarget ? (
        <div className="flex flex-col gap-0.5">
          <dt className="text-[12px] text-graphite">Oxygen target</dt>
          <dd className="flex flex-wrap items-center gap-2 font-medium">
            {read.oxygenTarget.text} <Cites ids={[read.oxygenTarget.line]} onLight={onLight} />
          </dd>
        </div>
      ) : null}
      {read.severity.score ? (
        <div className="flex flex-col gap-0.5">
          <dt className="text-[12px] text-graphite">Early-warning score</dt>
          <dd className="flex flex-wrap items-center gap-2 font-medium">
            {read.severity.score.total} at {read.severity.score.time} <Cites ids={[read.severity.score.line]} onLight={onLight} />
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

function Checks({ checks, attempts, passed, fixed }: { checks: CheckResult[]; attempts: number; passed: boolean; fixed?: string[] }) {
  const failed = checks.filter((c) => !c.pass);
  const group = (side: CheckResult["side"], title: string) => (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-graphite uppercase">{title}</span>
      <ul className="flex flex-col gap-1.5 text-[14px]">
        {checks.filter((c) => c.side === side).map((c) => (
          <li key={c.id} className="flex items-start gap-2">
            {c.pass ? <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} /> : <X aria-hidden className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} />}
            <span>
              {c.label}
              {c.pass ? "" : `. ${c.detail}`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <>
      {failed.length ? (
        <ul className="flex flex-col gap-1.5 rounded-[12px] bg-cream p-4 text-[14px]">
          {failed.map((c) => (
            <li key={c.id} className="flex items-start gap-2">
              <X aria-hidden className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>
                <span className="font-medium">{c.label}.</span> {c.detail}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <details className="rounded-[12px] border border-fog p-4">
        <summary className="cursor-pointer text-[14px] font-medium">
          Checks on the draft: {checks.length - failed.length} of {checks.length} passed{attempts === 2 ? (passed ? ", after one rewrite" : " after one rewrite") : ""}
        </summary>
        <div className="mt-3 grid gap-5 md:grid-cols-2">
          {group("missing", "Nothing missing")}
          {group("extra", "Nothing extra")}
        </div>
        <div className="mt-5">{group("form", "Form")}</div>
        {fixed?.length ? (
          <div className="mt-5 flex flex-col gap-1.5 text-[14px]">
            <span className="text-[12px] font-medium text-graphite uppercase">What the rewrite fixed</span>
            {fixed.map((x) => (
              <p key={x} className="text-graphite">{x}</p>
            ))}
          </div>
        ) : null}
      </details>
    </>
  );
}

/** The outgoing clinician edits the draft and signs. */
export function IpassCard({ h, read, readOnly, flagsLeft, checked, onSigned, onLight }: { h: Handoff; read: Read; readOnly: boolean; flagsLeft: number; checked: string[]; onSigned: (h: Handoff) => void; onLight: (ids: string[]) => void }) {
  const d = read.draft;
  const [severity, setSeverity] = useState<Severity>(read.severity.level);
  const [summary, setSummary] = useState(d.summary.map((x) => x.text).join(" "));
  const [actions, setActions] = useState<ActionItem[]>(d.actions);
  const [watch, setWatch] = useState<WatchItem[]>(d.watch);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [left, setLeft] = useState(false);

  // The summary is edited as one text; it keeps every fact and line the draft had.
  const original = d.summary.map((x) => x.text).join(" ");
  const content: HandoffContent = {
    summary: summary === original ? d.summary : [{ text: summary, facts: [...new Set(d.summary.flatMap((x) => x.facts))], cites: [...new Set(d.summary.flatMap((x) => x.cites))] }],
    actions,
    watch,
  };
  const missing = missingFacts(content, read.facts);
  const added = newInEdit(content, h);

  async function sign() {
    setBusy(true);
    setError(null);
    try {
      onSigned((await postJson<{ handoff: Handoff }>(`/api/handoffs/${h.id}/sign`, { severity, ...content, flagsChecked: checked, confirmMissing: left })).handoff);
    } catch (err) {
      setError(err instanceof ClientError ? err.appError : asAppError(err));
      setBusy(false);
    }
  }
  const setAction = (i: number, p: Partial<ActionItem>) => setActions(actions.map((a, n) => (n === i ? { ...a, ...p } : a)));
  const setPlan = (i: number, p: Partial<WatchItem>) => setWatch(watch.map((w, n) => (n === i ? { ...w, ...p } : w)));

  return (
    <div className="flex flex-col gap-5 rounded-[16px] border border-fog bg-paper p-6 md:p-8">
      <div className="flex flex-col gap-1">
        <h2 className="text-[24px] font-medium tracking-[-0.02em]">{d.passed ? "I-PASS handoff" : "I-PASS handoff: failed a check"}</h2>
        <p className="text-[14px] text-graphite">
          Written by M1{d.attempts === 2 ? " and rewritten once" : ""}, checked by plain code. {d.passed ? "Every open item Text to JSON read is here, and every number comes from a chart line." : "It still failed a check after one rewrite: fix it before you sign."} {readOnly ? `${h.provider.name} edits and signs it.` : "Edit anything, then sign."}
        </p>
      </div>
      <FromChart read={read} onLight={onLight} />

      <Letter letter="I" title="Illness severity">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Illness severity">
          {(["stable", "watcher", "unstable"] as Severity[]).map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={severity === l}
              disabled={readOnly}
              onClick={() => setSeverity(l)}
              className={`rounded-full border px-4 py-2 text-[14px] font-medium ${severity === l ? (l === "unstable" ? "border-ink bg-ink text-paper" : "border-ink bg-sky/40") : "border-fog text-graphite hover:border-silver"}`}
            >
              {SEVERITY_LABELS[l]}
            </button>
          ))}
        </div>
        {severity !== read.severity.level ? <p className="text-[12px] text-graphite">The app suggested {SEVERITY_LABELS[read.severity.level].toLowerCase()}. Your change goes into the log.</p> : null}
      </Letter>

      <Letter letter="P" title="Patient summary">
        <Textarea aria-label="Patient summary" rows={4} className="min-h-28 field-sizing-content" value={summary} onChange={(e) => setSummary(e.target.value)} readOnly={readOnly} />
        <span>
          <Cites ids={[...new Set(d.summary.flatMap((x) => x.cites))]} onLight={onLight} />
        </span>
      </Letter>

      <Letter letter="A" title="Action list" hint="Times and owners come from the chart. Fill in who does it where the chart does not say.">
        {actions.length === 0 ? <p className="text-[15px]">{missing.length ? "No actions on the list." : "Nothing to do overnight."}</p> : null}
        <ul className="flex flex-col gap-3">
          {actions.map((a, i) => (
            <li key={i} className="grid gap-2 rounded-[12px] border border-fog p-3 grid-cols-[1fr_auto]">
              <Textarea aria-label={`Action ${i + 1}`} rows={1} className="field-sizing-content !py-2 text-[15px]" value={a.text} onChange={(e) => setAction(i, { text: e.target.value })} readOnly={readOnly} />
              {readOnly ? null : (
                <button type="button" aria-label={`Remove action ${i + 1}`} onClick={() => setActions(actions.filter((_, n) => n !== i))} className="self-start rounded-full p-2 text-graphite hover:bg-cream hover:text-ink">
                  <X aria-hidden className="h-4 w-4" strokeWidth={1.5} />
                </button>
              )}
              <div className="col-span-2 flex flex-wrap items-center gap-2">
                <Input aria-label={`Action ${i + 1} due time`} type="time" value={a.due} onChange={(e) => setAction(i, { due: e.target.value, dueDay: e.target.value ? (a.dueDay ?? "today") : a.dueDay })} readOnly={readOnly} className="!w-[120px] !py-1.5 !text-[14px]" />
                {a.due || a.dueDay === "tomorrow" ? (
                  <Select aria-label={`Action ${i + 1} day`} value={a.dueDay ?? "today"} onChange={(e) => setAction(i, { dueDay: e.target.value as "today" | "tomorrow" })} disabled={readOnly} className="!w-[130px] !py-1.5 !text-[14px]">
                    <option value="today">Tonight</option>
                    <option value="tomorrow">Tomorrow</option>
                  </Select>
                ) : (
                  <span className="text-[12px] text-graphite">No time in the chart</span>
                )}
                <Input aria-label={`Action ${i + 1} owner`} placeholder="Who does it" value={a.owner} onChange={(e) => setAction(i, { owner: e.target.value })} readOnly={readOnly} className="!w-[170px] !py-1.5 !text-[14px]" />
                <Cites ids={a.cites} onLight={onLight} />
                {a.by === "clinician" ? <Badge tone="outline">Added by you</Badge> : null}
              </div>
            </li>
          ))}
        </ul>
        {readOnly ? null : (
          <button type="button" onClick={() => setActions([...actions, { text: "", due: "", owner: "", facts: [], cites: [], by: "clinician" }])} className="flex w-fit items-center gap-1.5 text-[14px] underline-offset-4 hover:underline">
            <Plus aria-hidden className="h-4 w-4" strokeWidth={1.5} /> Add an action
          </button>
        )}
      </Letter>

      <Letter letter="S" title="Situation awareness: if this, then that">
        {watch.length === 0 ? <p className="text-[15px]">No if/then plan in the chart.</p> : null}
        <ul className="flex flex-col gap-3">
          {watch.map((w, i) => (
            <li key={i} className={`grid gap-2 rounded-[12px] border p-3 grid-cols-[1fr_auto] ${w.by === "app" ? "border-ink bg-sky/20" : "border-fog"}`}>
              <div className="flex flex-col gap-2">
                {w.by === "app" ? (
                  <p className="text-[15px]">
                    <span className="font-medium">{w.if}.</span> {w.then}
                  </p>
                ) : (
                  <>
                    <label className="grid grid-cols-[44px_1fr] items-start gap-2 text-[14px]">
                      <span className="pt-2 font-medium">If</span>
                      <Textarea rows={1} className="field-sizing-content !py-2 text-[15px]" value={w.if} onChange={(e) => setPlan(i, { if: e.target.value })} readOnly={readOnly} />
                    </label>
                    <label className="grid grid-cols-[44px_1fr] items-start gap-2 text-[14px]">
                      <span className="pt-2 font-medium">Then</span>
                      <Textarea rows={1} className="field-sizing-content !py-2 text-[15px]" value={w.then} onChange={(e) => setPlan(i, { then: e.target.value })} readOnly={readOnly} />
                    </label>
                  </>
                )}
                <span className="flex items-center gap-2">
                  <Cites ids={w.cites} onLight={onLight} />
                  {w.by === "app" ? <span className="text-[12px] text-graphite">Added by the app. It never writes a plan: add yours below and this line goes away when you sign.</span> : w.by === "clinician" ? <Badge tone="outline">Written by you</Badge> : null}
                </span>
              </div>
              {readOnly ? null : (
                <button type="button" aria-label={`Remove plan ${i + 1}`} onClick={() => setWatch(watch.filter((_, n) => n !== i))} className="self-start rounded-full p-2 text-graphite hover:bg-cream hover:text-ink">
                  <X aria-hidden className="h-4 w-4" strokeWidth={1.5} />
                </button>
              )}
            </li>
          ))}
        </ul>
        {readOnly ? null : (
          <button type="button" onClick={() => setWatch([...watch, { if: "", then: "", facts: [], cites: [], by: "clinician" }])} className="flex w-fit items-center gap-1.5 text-[14px] underline-offset-4 hover:underline">
            <Plus aria-hidden className="h-4 w-4" strokeWidth={1.5} /> Add a plan
          </button>
        )}
      </Letter>

      <Letter letter="S" title="Synthesis by receiver" hint="The clinician taking over reads it back after you sign.">
        <Checks checks={d.checks} attempts={d.attempts} passed={d.passed} fixed={d.fixed} />
      </Letter>

      {missing.length && !readOnly ? (
        <label className="flex items-start gap-2 rounded-[12px] border border-ink p-3 text-[14px]">
          <input type="checkbox" checked={left} onChange={(e) => setLeft(e.target.checked)} className="mt-1 h-4 w-4 accent-ink" />
          <span>
            <span className="font-medium">Still open in the chart, not in this handoff:</span> {missing.map((f) => f.text).join("; ")}. Tick to leave {missing.length === 1 ? "it" : "them"} out on purpose.
          </span>
        </label>
      ) : null}
      {added.length && !readOnly ? (
        <p role="status" className="rounded-[12px] bg-cream p-3 text-[14px]">
          <span className="font-medium">Not in the chart:</span> {added.join(", ")}. Check for a typo. If you mean it, just sign.
        </p>
      ) : null}
      {error ? <ErrorNotice error={error} /> : null}
      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-3 border-t border-fog pt-5">
          <Button onClick={sign} disabled={busy || flagsLeft > 0 || (missing.length > 0 && !left) || !summary.trim()}>
            <PenLine aria-hidden className="h-4 w-4" strokeWidth={1.5} />
            Sign the handoff
          </Button>
          <span className="text-[14px] text-graphite">
            {flagsLeft ? `Tick the ${flagsLeft === 1 ? "flag" : `${flagsLeft} flags`} above first.` : missing.length && !left ? "Add the open items back, or tick to leave them out." : `Signs as ${h.provider.name}, ${h.provider.credentials}.`}
          </span>
        </div>
      )}
    </div>
  );
}

/** The signed handoff, as the night team reads it. */
export function SignedCard({ h, read, onLight, children }: { h: Handoff; read: Read; onLight: (ids: string[]) => void; children?: ReactNode }) {
  const s = h.signed!;
  return (
    <div className="flex flex-col gap-5 rounded-[16px] border border-fog bg-paper p-6 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-[24px] font-medium tracking-[-0.02em]">I-PASS handoff</h2>
          <p className="text-[14px] text-graphite">
            Signed by {s.by}, <time dateTime={s.at} suppressHydrationWarning>{formatDate(s.at)}</time>
            {s.edited ? ", edited after the draft" : ", as drafted"}.{s.leftOut.length ? ` Left out on purpose: ${s.leftOut.join("; ")}.` : ""}
          </p>
        </div>
        {children}
      </div>
      {s.failed?.length || read.flags.length ? (
        <div className="flex flex-col gap-2 rounded-[12px] border border-fog bg-cream p-4 text-[14px]">
          {s.failed?.length ? (
            <>
              <p className="font-medium">The draft failed {s.failed.length === 1 ? "a check" : `${s.failed.length} checks`} before {s.by} signed it{s.edited ? " with edits" : " as it was"}. Ask about it.</p>
              <ul className="flex list-disc flex-col gap-1 pl-5">
                {s.failed.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </>
          ) : null}
          {read.flags.length ? (
            <>
              <p className="font-medium">{s.by} checked before signing:</p>
              <ul className="flex list-disc flex-col gap-1 pl-5">
                {read.flags.map((f) => (
                  <li key={f.id}>
                    {f.text} <Cites ids={f.lines} onLight={onLight} />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
      <FromChart read={read} onLight={onLight} />
      <Letter letter="I" title="Illness severity">
        <span>
          <SeverityBadge level={s.severity} />
        </span>
      </Letter>
      <Letter letter="P" title="Patient summary">
        <p className="text-[16px]">{s.summary.map((x) => x.text).join(" ")}</p>
        <span>
          <Cites ids={[...new Set(s.summary.flatMap((x) => x.cites))]} onLight={onLight} />
        </span>
      </Letter>
      <Letter letter="A" title="Action list">
        {s.actions.length ? (
          <ul className="flex flex-col divide-y divide-fog">
            {s.actions.map((a, i) => (
              <li key={i} className="grid gap-1 py-2 text-[15px] sm:grid-cols-[130px_1fr_auto] sm:gap-3">
                <span className={a.due ? "font-medium" : "text-graphite"}>{dueLabel(a)}</span>
                <span>
                  {a.text}
                  {a.owner ? <span className="text-graphite"> · {a.owner}</span> : null}
                </span>
                <Cites ids={a.cites} onLight={onLight} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[15px]">{s.leftOut.length ? "No actions on the list." : "Nothing to do overnight."}</p>
        )}
      </Letter>
      <Letter letter="S" title="Situation awareness: if this, then that">
        {s.watch.length ? (
          <ul className="flex flex-col gap-2">
            {s.watch.map((w, i) => (
              <li key={i} className={`rounded-[12px] p-3 text-[15px] ${w.by === "app" ? "border border-ink bg-sky/20" : "bg-cream"}`}>
                <span className="font-medium">{planLabel(w)}:</span> {w.then} <Cites ids={w.cites} onLight={onLight} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[15px]">No if/then plan in the chart.</p>
        )}
      </Letter>
      {h.accepted ? null : (
        <Letter letter="S" title="Synthesis by receiver">
          <p className="text-[15px] text-graphite">Waiting for the clinician taking over to read it back.</p>
        </Letter>
      )}
    </div>
  );
}
