"use client";

import { BedDouble, FileStack, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorNotice } from "@/components/ui/ErrorNotice";
import { Field, Input, Select, Textarea } from "@/components/ui/Field";
import { asAppError, postJson } from "@/lib/client";
import type { SamplePatient } from "@/lib/samples";
import type { AppError } from "@/lib/types";

const CHART_PLACEHOLDER = `## Allergies
- Penicillin (hives)
## Orders
- 07:15 Code status: Full code
- 14:00 Basic metabolic panel at 22:00
## Vitals
- 16:00 BP 112/68, HR 88, RR 18, SpO2 94% on 2 L, T 98.2 F, alert
## Labs
- 06:00 Potassium 3.8 mmol/L
## Notes
### 16:30 Progress note, Dr. Rivera
Breathing easier. If potassium is below 3.5, give 40 mEq by mouth.`;

export function NewHandoffForm({ samples, handoffAt }: { samples: SamplePatient[]; handoffAt: string }) {
  const router = useRouter();
  const [f, setF] = useState({ name: "", age: "", sex: "", room: "", reason: "", handoffAt, chart: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });

  async function add(payload: object, key: string) {
    setError(null);
    setBusy(key);
    try {
      const { id } = await postJson<{ id: string }>("/api/handoffs", payload);
      router.push(`/handoffs/${id}`);
    } catch (err) {
      setError(asAppError(err));
      setBusy(null);
    }
  }

  /** All 8 samples at once: a full unit to hand over. */
  async function addAll() {
    setError(null);
    setBusy("all");
    try {
      for (const s of samples) await postJson("/api/handoffs", { sample: s.slug });
      router.push("/");
      router.refresh();
    } catch (err) {
      setError(asAppError(err));
      setBusy(null);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    add(f, "add");
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[520px_1fr]">
      <form onSubmit={submit} className="flex h-fit flex-col gap-5 rounded-[16px] border border-fog bg-paper p-6 md:p-8">
        <h2 className="flex items-center gap-2 text-[20px] font-medium">
          <BedDouble aria-hidden className="h-5 w-5" strokeWidth={1.5} /> The patient and the day&apos;s chart
        </h2>
        <Field label="Patient name" htmlFor="name">
          <Input id="name" value={f.name} onChange={(e) => set("name", e.target.value)} required />
        </Field>
        <div className="grid grid-cols-3 gap-4">
          <Field label="Room" htmlFor="room">
            <Input id="room" value={f.room} onChange={(e) => set("room", e.target.value)} required />
          </Field>
          <Field label="Age" htmlFor="age">
            <Input id="age" type="number" min={0} max={129} value={f.age} onChange={(e) => set("age", e.target.value)} />
          </Field>
          <Field label="Sex" htmlFor="sex">
            <Select id="sex" value={f.sex} onChange={(e) => set("sex", e.target.value)}>
              <option value="">Not given</option>
              <option value="female">Female</option>
              <option value="male">Male</option>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-[1fr_140px] gap-4">
          <Field label="Why they are in the hospital" htmlFor="reason">
            <Input id="reason" value={f.reason} onChange={(e) => set("reason", e.target.value)} placeholder="Heart failure exacerbation" required />
          </Field>
          <Field label="Handoff at" htmlFor="handoffAt">
            <Input id="handoffAt" type="time" value={f.handoffAt} onChange={(e) => set("handoffAt", e.target.value)} />
          </Field>
        </div>
        <Field label="Today's chart" htmlFor="chart" hint="Allergies, orders, vital signs, labs and notes under headings. Every order, vital sign and note needs its time: when two entries disagree, the newest wins.">
          <Textarea id="chart" rows={14} value={f.chart} onChange={(e) => set("chart", e.target.value)} placeholder={CHART_PLACEHOLDER} className="font-mono text-[14px]" required />
        </Field>
        <p className="text-[12px] text-graphite">Synthetic or de-identified charts only until you have a BAA in place.</p>
        {error ? <ErrorNotice error={error} /> : null}
        <Button type="submit" disabled={Boolean(busy)}>
          {busy === "add" ? <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : null}
          {busy === "add" ? "Adding the patient" : "Add the patient"}
        </Button>
        <p className="text-[12px] text-graphite">Nothing goes to Sully yet. Writing the handoff is the next step.</p>
      </form>

      <section aria-labelledby="samples-title" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="samples-title" className="flex items-center gap-2 text-[20px] font-medium">
            <FileStack aria-hidden className="h-5 w-5" strokeWidth={1.5} /> Or start from a sample patient
          </h2>
          <Button variant="secondary" size="sm" onClick={addAll} disabled={Boolean(busy)}>
            {busy === "all" ? <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : null}
            Add all {samples.length}
          </Button>
        </div>
        <p className="text-[14px] text-graphite">Synthetic patients with the traps a real unit sees: a code status changed at midday, an old NPO line copied into a later note, a blood culture still pending, a task already done, two notes that disagree on a blood thinner, another patient&apos;s line in the wrong chart.</p>
        <ul className="grid gap-3 md:grid-cols-2">
          {samples.map((s) => (
            <li key={s.slug}>
              <button
                type="button"
                onClick={() => add({ sample: s.slug }, s.slug)}
                disabled={Boolean(busy)}
                className="flex h-full w-full flex-col items-start gap-2 rounded-[16px] border border-fog bg-paper p-5 text-left hover:border-silver disabled:opacity-60"
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="text-[16px] font-medium">{s.title}</span>
                  {busy === s.slug ? <LoaderCircle aria-label="Loading" className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : null}
                </span>
                <span className="text-[14px] text-graphite">
                  Room {s.patient.room}, {s.patient.name}. {s.patient.reason}.
                </span>
                <Badge tone="outline" className="!whitespace-normal">{s.tests}</Badge>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
