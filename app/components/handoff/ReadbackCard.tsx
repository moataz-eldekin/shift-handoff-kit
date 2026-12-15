"use client";

import { Check, CircleAlert, Handshake } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ErrorNotice } from "@/components/ui/ErrorNotice";
import { Input, Textarea } from "@/components/ui/Field";
import { asAppError, postJson } from "@/lib/client";
import { formatDate } from "@/lib/format";
import { checkReadback } from "@/lib/readback";
import type { AppError, Handoff, KeyPoint, Read } from "@/lib/types";

/** The last S: the clinician taking over says it back, and plain code lights up what they did not say. */
export function ReadbackCard({ h, read, canAccept, sampleReadback, onAccepted }: { h: Handoff; read: Read; canAccept: boolean; sampleReadback?: string; onAccepted: (h: Handoff) => void }) {
  const [text, setText] = useState("");
  const [ticked, setTicked] = useState<string[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const points = useMemo(() => checkReadback(text, h.signed!, read.codeStatus, read.allergies), [text, h.signed, read]);
  const left = points.filter((p) => !p.said && !ticked.includes(p.id));
  const started = text.trim().length >= 20;
  const a = h.accepted;

  if (a) {
    const t = a.points.filter((p) => p.ticked).length;
    return (
      <div className="flex flex-col gap-4 rounded-[16px] border border-ink bg-paper p-6 md:p-8">
        <div className="flex flex-col gap-1">
          <h2 className="flex items-center gap-2 text-[20px] font-medium">
            <Handshake aria-hidden className="h-5 w-5" strokeWidth={1.5} /> {a.by} has taken over
          </h2>
          <p className="text-[14px] text-graphite">
            <time dateTime={a.at} suppressHydrationWarning>{formatDate(a.at)}</time>. {a.points.length - t} of {a.points.length} key points said back{t ? `, ${t} ticked after being highlighted` : ""}.
          </p>
        </div>
        <blockquote className="rounded-[12px] bg-cream p-4 text-[15px]">{a.readback}</blockquote>
        {a.question ? (
          <p className="text-[15px]">
            <span className="font-medium">Question for {h.provider.name}:</span> {a.question}
          </p>
        ) : null}
        <Points points={a.points} ticked={a.points.filter((p) => p.ticked).map((p) => p.id)} started />
      </div>
    );
  }

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      onAccepted((await postJson<{ handoff: Handoff }>(`/api/handoffs/${h.id}/accept`, { readback: text, ticked, question })).handoff);
    } catch (err) {
      setError(asAppError(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 rounded-[16px] border border-ink bg-paper p-6 md:p-8">
      <div className="flex flex-col gap-1">
        <h2 className="text-[20px] font-medium">Read it back</h2>
        <p className="text-[14px] text-graphite">Read the handoff below, then say it back in your own words: how sick, code status, allergies, what to do and when, and what to do if. Anything you miss is highlighted.</p>
      </div>
      {canAccept ? (
        <>
          <Textarea aria-label="Your read-back" rows={5} className="min-h-32 field-sizing-content" value={text} onChange={(e) => setText(e.target.value)} placeholder="Bennett in 412, heart failure, stable, DNR/DNI. Basic metabolic panel at 22:00..." />
          {sampleReadback && !text ? (
            <button type="button" onClick={() => setText(sampleReadback)} className="w-fit text-[14px] underline-offset-4 hover:underline">
              Use the sample read-back
            </button>
          ) : null}
        </>
      ) : (
        <p className="text-[14px] text-graphite">Only a provider can take over a patient.</p>
      )}
      <Points points={points} ticked={ticked} started={started} onTick={canAccept ? (id, on) => setTicked(on ? [...ticked, id] : ticked.filter((x) => x !== id)) : undefined} />
      {canAccept ? (
        <>
          <Input aria-label="A question for the day team (optional)" placeholder="A question for the day team (optional)" value={question} onChange={(e) => setQuestion(e.target.value)} />
          {error ? <ErrorNotice error={error} /> : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={accept} disabled={busy || !started || left.length > 0}>
              <Handshake aria-hidden className="h-4 w-4" strokeWidth={1.5} />
              Take over the patient
            </Button>
            <span className="text-[14px] text-graphite">{!started ? "Read it back first." : left.length ? `${left.length} key point${left.length === 1 ? "" : "s"} not said yet. Say ${left.length === 1 ? "it" : "them"}, or tick that you have ${left.length === 1 ? "it" : "them"}.` : "Every key point is covered."}</span>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Points({ points, ticked, started, onTick }: { points: KeyPoint[]; ticked: string[]; started: boolean; onTick?: (id: string, on: boolean) => void }) {
  return (
    <ul className="flex flex-col gap-1.5 text-[14px]">
      {points.map((p) => {
        const missed = started && !p.said;
        const has = ticked.includes(p.id);
        return (
          <li key={p.id} className={`flex items-start gap-2 rounded-[8px] px-2 py-1 ${missed && !has ? "bg-sky/30" : ""}`}>
            {p.said ? (
              <Check aria-label="Said" className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} />
            ) : missed && onTick ? (
              <input type="checkbox" aria-label={`I have it: ${p.label}`} checked={has} onChange={(e) => onTick(p.id, e.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-ink" />
            ) : missed ? (
              <CircleAlert aria-label="Not said" className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} />
            ) : (
              <span aria-hidden className="mt-0.5 h-4 w-4 shrink-0 rounded-full border border-fog" />
            )}
            <span className={p.said ? "text-graphite" : missed && !has ? "font-medium" : ""}>
              {p.label}
              {missed ? <span className="text-graphite">{has ? " (ticked)" : " (not said)"}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
