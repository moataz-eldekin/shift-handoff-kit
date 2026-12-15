/**
 * The whole run for one patient:
 *   1. the chart was split into timed lines when it was added (lib/parse.ts)
 *   2. Sully Text to JSON reads the chart: problems, tasks, pending results, plans, medicine changes, diet,
 *      allergies, code status (lib/extract.ts, cached)
 *   3. plain code decides what is still true (lib/facts.ts) and how sick the patient is (lib/severity.ts)
 *   4. Sully M1 takes a second look at the severity (it can only raise it) and writes the handoff (lib/draft.ts)
 *   5. plain code checks it both ways; one rewrite; a draft that still fails is kept and marked
 *   6. the outgoing clinician edits and signs (signHandoff); the incoming one reads it back and accepts (acceptHandoff)
 *
 * Never runs twice at once, and never retries a billable request.
 */
import { missingFacts, newInEdit, sortActions } from "./carry";
import { isDemoMode } from "./config";
import { callDraft, checkDraft, draftRequest, rewriteMessage, systemPrompt, userMessage, withNoPlan, type CheckedDraft } from "./draft";
import { toAppError } from "./errors";
import { CHART_SCHEMA, chartBlock, hashText, readChart, readKey } from "./extract";
import { buildFacts, severityFlags, unreadFlags } from "./facts";
import { SEVERITY_LABELS } from "./labels";
import { parseVitals } from "./parse";
import { checkReadback } from "./readback";
import { demoResults } from "./samples";
import { higher, oxygenTarget, plainSeverity, SEVERITY_ORDER, VITALS_MAX_AGE_HOURS, vitalsTooOld } from "./severity";
import { demoCall, SullyError, TEXT_TO_JSON_PATH, type ChatMessage } from "./sully";
import { getHandoff, updateHandoff } from "./store";
import type { ApiCall, Handoff, HandoffContent, Read, Severity } from "./types";

const STALE_MS = 10 * 60_000;

export type RunHooks = {
  /** Called before each billable call. Return false to stop (for example a daily cap). */
  allowCall?: () => Promise<boolean>;
};

/** Marks the run as started. Returns false if one is already in progress, or the handoff is signed. */
export async function claimRun(id: string): Promise<boolean> {
  let claimed = false;
  await updateHandoff(id, (h) => {
    const running = h.run.status === "running" && h.run.startedAt && Date.now() - new Date(h.run.startedAt).getTime() < STALE_MS;
    if (running || h.signed) return;
    h.run = { status: "running", startedAt: new Date().toISOString(), progress: "Reading the chart" };
    claimed = true;
  });
  return claimed;
}

/** The key M1's recorded draft is saved under: the exact messages it was sent. */
export function draftKey(messages: ChatMessage[]): string {
  return hashText(JSON.stringify(messages));
}

export async function runHandoff(id: string, hooks: RunHooks = {}): Promise<Handoff | undefined> {
  const start = await getHandoff(id);
  if (!start) return undefined;
  const demo = isDemoMode();
  const recorded = await demoResults(start.sample);
  const calls: ApiCall[] = [];
  let limited = false;
  const allow = async () => {
    if (demo) return false;
    if (!hooks.allowCall) return true;
    const ok = await hooks.allowCall();
    if (!ok) limited = true;
    return ok;
  };
  const cannot = () =>
    limited
      ? Object.assign(new Error("limit"), { appError: { title: "Today's live limit is used up", message: "This shared demo has used today's live Sully calls. Try a sample patient, which replays a recorded run, or come back tomorrow." } })
      : Object.assign(new Error("demo"), { appError: { title: "Demo mode reads only the sample patients", message: "There are no Sully keys in .env.local, so nothing was read and no handoff was written. Add your keys to use your own charts." } });

  try {
    // Step 2: Text to JSON reads the chart (cached by the schema and the text).
    const block = chartBlock(start.chart, start.patient);
    const key = readKey(block);
    let raw = start.read?.key === key ? start.read.raw : undefined;
    if (raw === undefined) {
      if (await allow()) {
        try {
          const r = await readChart(block);
          raw = r.raw;
          calls.push(r.call);
        } catch (err) {
          if (err instanceof SullyError) calls.push(err.call);
          throw err;
        }
      } else if (recorded?.read[key] !== undefined) {
        raw = recorded.read[key];
        calls.push(recordedCall("Read the chart", { text: block, schema: CHART_SCHEMA }, { data: raw }, TEXT_TO_JSON_PATH, demo));
      } else throw cannot();
    }

    // Step 3: what is still true, and how sick the patient is.
    await updateHandoff(id, (h) => void (h.run.progress = "Sorting out what is still true"));
    const { facts, flags, excluded } = buildFacts(raw, start.chart, start.patient, start.handoffAt);
    const vitals = parseVitals(start.chart.filter((l) => !excluded.has(l.id)));
    const target = oxygenTarget(start.chart.filter((l) => !excluded.has(l.id)));
    const severity = plainSeverity(vitals, start.chart, excluded);

    // Steps 4 and 5: M1's second look and the handoff, then the checks and at most one rewrite.
    await updateHandoff(id, (h) => void (h.run.progress = "Writing the handoff"));
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt() },
      { role: "user", content: userMessage(start.patient, start.handoffAt, start.chart, facts, excluded, severity) },
    ];
    const dKey = draftKey(messages);
    const check = (x: unknown) => checkDraft(x, start.patient, start.chart, facts, excluded, severity);
    let m1: unknown;
    let attempts = 1;
    const looks: CheckedDraft[] = [];
    if (await allow()) {
      const first = await callDraft(messages, "Write the handoff");
      calls.push(first.call);
      m1 = first.raw;
      looks.push(check(m1));
      if (looks[0].issues.length && (await allow())) {
        await updateHandoff(id, (h) => void (h.run.progress = "Fixing what the checks found"));
        const again = await callDraft([...messages, { role: "assistant", content: JSON.stringify(m1) }, { role: "user", content: rewriteMessage(looks[0].issues) }], "Write the handoff again");
        calls.push(again.call);
        attempts = 2;
        const second = check(again.raw);
        // Keep the better of the two: a rewrite can break what was right.
        if (second.issues.length <= looks[0].issues.length) m1 = again.raw;
        looks.push(second);
      }
    } else if (recorded?.drafts[dKey] !== undefined) {
      m1 = recorded.drafts[dKey];
      calls.push(recordedCall("Write the handoff", draftRequest(messages), { choices: [{ message: { content: JSON.stringify(m1) } }] }, undefined, demo));
    } else throw cannot();

    const kept = check(m1);
    if (!looks.length) looks.push(kept);
    // Raising is always the safe direction: the highest level M1 gave counts, even if the rewrite dropped it.
    for (const look of looks) {
      if (!look.m1Level) continue;
      severity.m1 = severity.m1 ? higher(severity.m1, look.m1Level) : look.m1Level;
      if (SEVERITY_ORDER[look.m1Level] <= SEVERITY_ORDER[severity.level]) continue;
      const lines = look.m1Reason?.lines ?? [];
      severity.reasons.push({ level: look.m1Level, rule: "m1", text: lines.length ? `M1 raised it because of: ${lines.slice(0, 3).map((x) => quoteLine(start.chart, x)).join("; ")}` : "M1 raised it without pointing to a line", lines, source: "m1" });
      severity.level = higher(severity.level, look.m1Level);
    }
    const said = [...kept.content.summary, ...kept.content.actions, ...kept.content.watch].flatMap((i) => i.cites);
    unreadFlags(flags, facts, start.chart, excluded, said, kept.content.actions, start.handoffAt);
    severityFlags(flags, facts, severity.level, vitalsTooOld(vitals, start.handoffAt), VITALS_MAX_AGE_HOURS);

    const read: Read = {
      facts,
      flags,
      severity,
      codeStatus: facts.find((f) => f.kind === "code" && f.state === "open"),
      allergies: facts.filter((f) => f.kind === "allergy" && f.state === "open"),
      oxygenTarget: target ? { text: "SpO2 88 to 92%", line: target.id } : undefined,
      draft: { ...withNoPlan(kept.content, severity.level, facts), checks: kept.checks, issues: kept.issues, fixed: attempts === 2 && !kept.issues.length ? looks[0].issues.map((i) => i.text) : undefined, attempts, passed: kept.issues.length === 0 },
      raw,
      m1,
      draftKey: dKey,
      key,
      at: new Date().toISOString(),
    };
    return await updateHandoff(id, (h) => {
      h.read = read;
      h.run = {
        status: "done",
        startedAt: h.run.startedAt,
        finishedAt: new Date().toISOString(),
        result: { tasks: read.draft.actions.length, level: severity.level, passed: read.draft.passed, flags: flags.length },
      };
      h.calls.push(...calls.splice(0));
      h.log.push({ at: new Date().toISOString(), by: "App", text: `Wrote the handoff: ${SEVERITY_LABELS[severity.level]}, ${read.draft.actions.length} on the action list, ${flags.length} to check, draft ${read.draft.passed ? "passed" : "failed"} the checks.` });
    });
  } catch (err) {
    return await updateHandoff(id, (h) => {
      h.run = { ...h.run, status: "error", finishedAt: new Date().toISOString(), progress: undefined, error: toAppError(err) };
      h.calls.push(...calls.splice(0));
      if (err instanceof SullyError && !h.calls.some((x) => x.id === err.call.id)) h.calls.push(err.call);
    });
  }
}

// ---------- Step 6: two signatures ----------

export type SignInput = { content: HandoffContent; severity: Severity; flagsChecked: string[]; note: string; confirmMissing: boolean };

/**
 * The outgoing clinician signs. Refused until every flag is checked, and until they confirm any open item their
 * edits left out. The severity can be raised by the clinician, or lowered with the change kept in the log.
 */
export async function signHandoff(id: string, input: SignInput, by: { id: string; name: string }): Promise<{ handoff?: Handoff; unchecked?: string[]; missing?: string[] }> {
  let refused: { unchecked?: string[]; missing?: string[] } | undefined;
  const handoff = await updateHandoff(id, (h) => {
    if (!h.read || h.signed) return;
    const unchecked = h.read.flags.filter((f) => !input.flagsChecked.includes(f.id)).map((f) => f.text);
    if (unchecked.length) return void (refused = { unchecked });
    // Once the clinician writes a plan, the app's "no plan written" line is no longer true.
    const planned = input.content.watch.some((w) => w.by !== "app");
    const content = { ...input.content, actions: sortActions(input.content.actions), watch: input.content.watch.filter((w) => w.by !== "app" || !planned) };
    const missing = missingFacts(content, h.read.facts).map((f) => f.text);
    if (missing.length && !input.confirmMissing) return void (refused = { missing });
    const added = newInEdit(content, h);
    const d = h.read.draft;
    const same = JSON.stringify([d.summary.map((x) => x.text), d.actions.map((a) => [a.text, a.due, a.owner]), d.watch.map((w) => [w.if, w.then])]) === JSON.stringify([content.summary.map((x) => x.text), content.actions.map((a) => [a.text, a.due, a.owner]), content.watch.map((w) => [w.if, w.then])]);
    const at = new Date().toISOString();
    h.signed = { ...content, severity: input.severity, edited: !same || input.severity !== h.read.severity.level, leftOut: missing, flagsChecked: input.flagsChecked, ...(d.passed ? {} : { failed: d.issues.map((i) => i.text) }), note: input.note, by: by.name, byId: by.id, at };
    if (input.severity !== h.read.severity.level) h.log.push({ at, by: by.name, text: `Changed the severity from ${SEVERITY_LABELS[h.read.severity.level]} to ${SEVERITY_LABELS[input.severity]}.` });
    h.log.push({ at, by: by.name, text: `Signed the handoff${same ? " as drafted" : " with edits"}${h.read.flags.length ? `, ${h.read.flags.length} flag${h.read.flags.length === 1 ? "" : "s"} checked` : ""}${d.passed ? "" : `. The draft had failed ${d.issues.length === 1 ? "a check" : `${d.issues.length} checks`}`}${added.length ? `. Not in the chart: ${added.join(", ")}` : ""}${missing.length ? `. Left out on purpose: ${missing.join("; ")}` : ""}.` });
  });
  return refused ?? { handoff };
}

/** The incoming clinician accepts. Refused while a key point was neither said nor ticked. Plain code checks the read-back again here. */
export async function acceptHandoff(id: string, input: { readback: string; ticked: string[]; question: string }, by: { id: string; name: string }): Promise<{ handoff?: Handoff; missing?: string[] }> {
  let missing: string[] = [];
  const handoff = await updateHandoff(id, (h) => {
    if (!h.read || !h.signed || h.accepted) return;
    const points = checkReadback(input.readback, h.signed, h.read.codeStatus, h.read.allergies).map((p) => (p.said ? p : { ...p, ticked: input.ticked.includes(p.id) }));
    missing = points.filter((p) => !p.said && !p.ticked).map((p) => p.label);
    if (missing.length) return;
    const at = new Date().toISOString();
    h.accepted = { readback: input.readback, points, question: input.question, by: by.name, byId: by.id, at };
    const ticked = points.filter((p) => p.ticked).length;
    h.log.push({ at, by: by.name, text: `Read the handoff back (${points.length - ticked} of ${points.length} key points said${ticked ? `, ${ticked} ticked after being highlighted` : ""}) and took over the patient.${input.question ? ` Question: ${input.question}` : ""}` });
  });
  return missing.length ? { missing } : { handoff };
}

/** The outgoing clinician takes the signature back to change something. Not after the patient was accepted. */
export async function unsign(id: string, by: string): Promise<Handoff | undefined> {
  return updateHandoff(id, (h) => {
    if (!h.signed || h.accepted) return;
    delete h.signed;
    h.log.push({ at: new Date().toISOString(), by, text: "Took back the signature to change the handoff." });
  });
}

/** M1's reason is shown in the chart's words, never its own: the lines it points to. */
function quoteLine(chart: Handoff["chart"], id: string): string {
  const text = chart.find((l) => l.id === id)?.text ?? id;
  return `"${text.length > 110 ? `${text.slice(0, 107).trimEnd()}...` : text}"`;
}

function recordedCall(label: string, body: unknown, response: unknown, path: string | undefined, demo: boolean): ApiCall {
  const call = demoCall(`${label}${demo ? "" : " (recorded)"}`, body, response, path);
  call.note = demo ? "Demo mode: this request was not sent. The response is a recorded live run." : "Today's live limit is used up, so this is a recorded live run. The request was not sent.";
  return call;
}
