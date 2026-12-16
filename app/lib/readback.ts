/**
 * Step 6, the last S in I-PASS: synthesis by the receiver. The night clinician says the handoff back in their own
 * words and plain code checks which key points they said: the severity, the code status, each allergy, each action
 * with its time, and each if/then plan. A point they did not say is highlighted; they say it, or tick that they
 * have it, before they can accept. No model. Browser-safe, so the list updates while they type.
 */
import { dueLabel, planLabel } from "./format";
import { SEVERITY_LABELS } from "./labels";
import { sentences } from "./parse";
import { apart, CALLS, codesIn, covers, dosesIn, genericNames, keyWords, limitsIn, medicinesIn, numbersIn, shared, taskKind, timesIn } from "./terms";
import type { Fact, KeyPoint, Severity, Signed } from "./types";

const SAYS_NO = /\b(do not|don't|dont|doesn't|never|no need|not needed|nothing|skip|cancel(?:led)?|ignore|forget|refused|refuses|declined|(?:doesn't|don't|does not|do not) matter)\b/i;
const HOLD = /\b(hold|holding|held|holds|stop|stopped|stopping|skip|off|pause|paused|avoid|npo|nothing (?:to eat|by mouth)|on hold|discontinued?)\b/i;
const NOT_HOLD = /\b(?:do not|don't|dont|not|no need to|never|no longer|instead of|stop)\s+(?:to\s+)?(?:on\s+)?(?:hold|holding|stop|stopping|skip|held|avoid|npo)\b|\b(?:hold|npo)\b[^.;,]{0,15}\b(?:lifted|over|ended|finished)\b|\boff hold\b/i;
/** "Don't give it": for a medicine on hold, this is right. */
const NOT_GIVE = /\b(?:do not|don't|dont|never|no)\s+(?:give|start|take|restart|resume)\b/i;
/** A result, said for a test that has none yet. */
const RESULT = /\b(negative|positive|normal|no growth|grew|came back|unremarkable|resulted|clean|looks? (?:good|fine|ok|okay|better))\b/i;
const DOING = /\b(give|gets?|start|restart|resume|continue|check|recheck|repeat|draw|follow|chase|call|tell|get|obtain|send|hold|holding|held|stop|stopped|skip|no|not|don't|if|is|are|was|has|keep|needs?|avoid|fine|usual|ordered)\b|\d/i;
const GIVE = /\b(give|gets?|restart|resume|continue|keep giving|keep taking|start|as (?:usual|ordered|scheduled|before|normal)|(?:is|are) (?:fine|ok|okay|safe)|ok to|can have|running|going)\b/i;
/** "Is done", "already called": they think it is finished. "Needs to be done" is fine. */
const FINISHED = /\b(?:already|is|are|was|were|has been|have been|got|been)\s+(?:already\s+|all\s+)?(?:done|given|drawn|taken|completed?|finished|called|sent(?: off)?|repeated|transfused|started|in|back)\b|\balready\b|\bwent in\b|\b(?:he|she|they|patient) (?:got|received|had)\b|\b(?:called|drawn|given|sent|repeated|transfused) (?:at|around|earlier|this)\b/i;

/** The severities a text gives the patient. "Not stable" and "blood pressure is stable" do not count. */
function levelsIn(text: string): Severity[] {
  return (["stable", "watcher", "unstable"] as const).filter((level) =>
    [...text.matchAll(new RegExp(`\\b${level}\\b`, "gi"))].some((m) => {
      const before = text.slice(0, m.index);
      if (/\b(not|no|isn't|no longer|never|hardly|was|were|might be|may be|maybe|could be|should (?:he|she|they) be)\s+(an?\s+|yet\s+|very\s+)?$/i.test(before)) return false;
      if (/^\s*(?:earlier|before|yesterday|this morning|until)\b/i.test(text.slice(m.index! + level.length))) return false;
      return level !== "stable" || !/\b(pressures?|bp|vitals?|signs|hemoglobin|hgb|rate|hr|oxygen|sats?|potassium|creatinine|rhythm|temperature|pain|labs?)\b[^.;,]{0,20}$/i.test(before);
    }),
  );
}

/** The parts of a sentence around "but", "and", commas. */
const clauses = (p: string) => p.split(/[,;]|\bbut\b|\band\b|\bthen\b/i);

/**
 * The parts of a sentence that each say one thing. A part that names no item, or that has no verb and no number
 * ("hold apixaban and the aspirin"), belongs to the part before it.
 */
function segments(p: string, items: string[]): string[] {
  const listed = new Set(items.flatMap(medicinesIn));
  const out: string[] = [];
  let lead = "";
  let joiner = "";
  for (const [i, c] of p.split(/([,;]|\bbut\b|\band\b|\bthen\b)/i).entries()) {
    if (i % 2) {
      joiner = c;
      continue;
    }
    // "Hold the aspirin but apixaban is fine": aspirin is not on the list, and the hold is its own.
    const other = medicinesIn(c).some((m) => !listed.has(m)) && !medicinesIn(c).some((m) => listed.has(m));
    const about = other || items.some((x) => shared(c, x).length > 0);
    // "Hold apixaban and prednisone at 21:00": the hold is for both. "Hold apixaban, prednisone at 21:00": two things.
    const own = DOING.test(/^and$/i.test(joiner) ? c.replace(/\b(?:at|by|around)\s+\d[\d:]*(?:\s*[ap]m)?/gi, " ") : c);
    if (about && (own || !out.length)) {
      out.push(`${lead} ${c}`);
      lead = "";
    } else if (out.length) out[out.length - 1] += `, ${c}`;
    else lead += ` ${c}`;
  }
  return out;
}

export function keyPoints(signed: Signed, code: Fact | undefined, allergies: Fact[]): KeyPoint[] {
  const out: KeyPoint[] = [{ id: "severity", label: SEVERITY_LABELS[signed.severity], kind: "severity", said: false }];
  if (code) out.push({ id: "code", label: code.text, kind: "code", said: false });
  allergies.filter((a) => !/^(none|no known)/i.test(a.text)).forEach((a, i) => out.push({ id: `allergy-${i}`, label: `Allergy: ${a.text}`, kind: "allergy", said: false }));
  signed.actions.forEach((a, i) => out.push({ id: `task-${i}`, label: `${a.text}${a.due || a.dueDay === "tomorrow" ? ` (${dueLabel(a).toLowerCase()})` : ""}`, kind: "task", said: false }));
  signed.watch.forEach((w, i) => {
    out.push({ id: `plan-${i}`, label: `${planLabel(w)}: ${w.then}`, kind: "plan", said: false });
  });
  return out;
}

export function checkReadback(spoken: string, signed: Signed, code: Fact | undefined, allergies: Fact[]): KeyPoint[] {
  // "One unit", "two tablets": the number may be a word.
  const HOURS: Record<string, number> = { five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11 };
  // "Dopplers of both legs" is the left and the right one. PT, OT and ID in capitals are teams.
  const list = [...signed.actions.map((a) => a.text), ...signed.watch.map((w) => `${w.if} ${w.then}`)].join("\n");
  // "Sats under 90", "fever over 101", "she spikes over 101": said for the saturation and the temperature. "Cultures" are the blood cultures when the list has no others.
  // Cut into sentences first: a brand name turned generic ("Ativan" to "lorazepam") no longer starts with a capital.
  const heard = spoken
    .split("\n")
    .flatMap((p) => sentences(p))
    .join("\n")
    .replace(/\b(?:turn|bump|crank|go) (?:the (?:o2|oxygen) )?up(?: on)?\b/gi, (m) => (/o2|oxygen/i.test(m) ? "increase oxygen" : "increase"))
    .replace(/\b(?:o2 |oxygen )?sats\b/gi, "oxygen saturation")
    .replace(/\bdesats?\b(?= (?:below|under|to|<))/gi, "has oxygen saturation")
    .replace(/(?<!\bno )\b(?:(?:a |any )?fever|spikes?(?: a (?:fever|temp))?)(?= (?:is |goes |of )?(?:over|above|>))/gi, "temperature")
    .replace(/(?<!\b(?:blood|urine|sputum|wound|stool|csf|fluid) )\bcultures\b/gi, (m) => (/\bblood cultures?\b/i.test(list) && !/\b(?:urine|sputum|wound|stool|csf|fluid) cultures?\b/i.test(list) ? "blood cultures" : m));
  const pair = [...signed.actions.map((a) => a.text), ...signed.watch.map((w) => `${w.if} ${w.then}`)].some((t) => /\bboth\b/i.test(t)) ? heard : heard.replace(/\bboth (?=(?:legs|arms|feet|hands|wrists|ankles|knees|hips|shoulders)\b)/gi, "left/right ");
  const plain = pair.replace(/\ba(?= unit of\b)/gi, "1").replace(/\b(at|by|around)\s+(five|six|seven|eight|nine|ten|[5-9]|10)(?=\s+(?:o'clock\s+)?(?:in the morning|tomorrow morning)\b)/gi, (_, w: string, h: string) => `${w} ${HOURS[h.toLowerCase()] ?? h} am`).replace(/(?<![Vv]itamin )\bK\b(?=\s*(?:,|and\b|at\b|is\b|under\b|below\b|over\b|above\b|less\b|<))/g, "potassium").replace(/\bPT\b(?!\s*\/|\s*INR)/g, "physical therapy").replace(/\bOT\b/g, "occupational therapy").replace(/\bID\b/g, "infectious disease");
  const evening = plain.replace(/\b(at|by|around)\s+(five|six|seven|eight|nine|ten|eleven|[5-9]|1[01])(?=\s+(?:o'clock\s+)?(?:tonight|this evening)\b)/gi, (_, w: string, h: string) => `${w} ${HOURS[h.toLowerCase()] ?? h} pm`);
  const text = genericNames(evening).replace(/\b(at|by|around|from|after)\s+([01]\d|2[0-3])([0-5]\d)\b(?!\s*(?:mg|mcg|ml|units?|meq|of)\b)/gi, "$1 $2:$3").replace(/\b(one|two|three|four|five|six|eight|ten)(?=\s+(?:more |extra |another )?(?:units?|tabs?|tablets?|puffs?|liters?|grams?|doses?)\b)/gi, (w) => String({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8, ten: 10 }[w.toLowerCase()]));
  const parts = text.split("\n").flatMap((p) => sentences(p)).flatMap((p) => p.split(/(?<=\bif\b.*),\s*(?:and |but )?(?=if\b)/i)).map((p) => {
    // "Hold apixaban tonight and restart it tomorrow": "it" is the one medicine the sentence names.
    const meds = medicinesIn(p);
    return meds.length === 1 ? p.replace(/\b(give|start|restart|resume|hold|stop|continue) it\b/gi, `$1 ${meds[0]}`) : p;
    // A question is not a read-back.
  }).filter((p) => !/\?\s*$/.test(p)).map((p, i, all) => {
    // "If systolic is over 190 ... If it's under 120": "it" is what the sentence before measured.
    const what = i && /^\W*(?:and |but )?if it(?:'s| is| goes| drops| falls| rises)?\b/i.test(p) ? all[i - 1].match(/\bif (?:the |his |her |their )?([a-z][a-z ]{1,30}?) (?:is|goes|drops|falls|rises|gets|stays)\b/i)?.[1] : undefined;
    return what && !/^(?:it|he|she|they)$/i.test(what) ? p.replace(/\bif it('s)?\b/i, (_, s) => `if ${what}${s ? " is" : ""}`) : p;
  });
  const told = parts.join("\n");
  const items = signed.actions.map((a) => a.text);
  const known = allergies.filter((a) => !/^(none|no known)/i.test(a.text));
  return keyPoints(signed, code, allergies).map((k) => {
    let said = false;
    if (k.kind === "severity") {
      // Two different levels in one read-back is not a clear answer.
      const levels = levelsIn(told);
      said = levels.length === 1 && levels[0] === signed.severity;
    } else if (k.kind === "code") {
      const codes = codesIn(told);
      said = code?.code === "limited" ? /\blimited\b/i.test(told) && !codes.includes("full_code") : codes.length === 1 && codes[0] === code?.code;
    } else if (k.kind === "allergy") {
      const name = known[Number(k.id.split("-")[1])].text.replace(/\(.*\)/, "");
      const about = parts.filter((p) => shared(p, name).length > 0);
      // "No penicillin allergy", "not allergic to penicillin": the opposite. "No penicillin" on its own is a warning.
      const denied = (p: string) => /\b(not|isn't|never|denies)\s+(\w+\s+)?allergic\b/i.test(p) || clauses(p).some((c) => shared(c, name).length > 0 && (/\b(no|not|denies|without)\b[^.]*\ballerg/i.test(c) || /\btolerat\w*|\bno (?:rash|hives|reactions?|problems?)\b/i.test(c) || (GIVE.test(c) && !NOT_GIVE.test(c) && !/\b(no|avoid|not)\b/i.test(c))));
      said = about.some((p) => /\b(allerg\w*|reaction|anaphyla\w*|avoid|no|rash|hives|intoleran\w*)\b/i.test(p)) && !about.some(denied);
    } else if (k.kind === "task") {
      const a = signed.actions[Number(k.id.split("-")[1])];
      const words = keyWords(a.text);
      const hold = /^(hold|stop|avoid|keep|npo|no)\b/i.test(a.text);
      const doses = dosesIn(a.text);
      const give = taskKind(a.text) === "give";
      const start = /^(?:start|restart|resume|give)\b/i.test(a.text);
      said = parts.some((p) => {
        const common = shared(p, a.text).length;
        const times = timesIn(p);
        const onTime = !a.due || times.includes(a.due);
        // One shared word is enough with the right time, or when the action has only one or two.
        if (!common || (common < 2 && words.size > 2 && !(a.due && onTime))) return false;
        // What the sentence says about this item alone.
        // "CT abdomen" for "CT chest", "right leg" for "left leg", "by mouth" for "IV", "her son" for "her daughter".
        const own = segments(p, items).filter((c) => shared(c, a.text).length > 0 && !apart(c, a.text) && !(medicinesIn(a.text).length && medicinesIn(c).length && !medicinesIn(c).some((m) => medicinesIn(a.text).includes(m))));
        if (!own.length || (/\b(left|right)\b/i.test(a.text) && !own.some((c) => /\b(left|right)\b/i.test(c)))) return false;
        // "CT chest" is half of "CT chest and abdomen".
        if (!covers(p, a.text)) return false;
        // "Tomorrow" or "next week" for something due tonight, or for tomorrow.
        const day = (c: string) => c.match(/\b(tomorrow|next week|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i)?.[0].toLowerCase();
        const wrongDay = (c: string) => { const d = day(c); return Boolean(d && !a.text.toLowerCase().includes(d) && !(d === "tomorrow" && a.dueDay === "tomorrow") && !/\b(tonight|today|this evening)\b/i.test(c)); };
        if (own.every(wrongDay)) return false;
        // A condition the list does not have: "if he is wet".
        if (own.some((c) => /\bif (?:he|she|they|needed|it)\b[^,.\d]*$/i.test(c)) && !/\bif\b/i.test(a.text)) return false;
        // "Restart it tonight" for a restart tomorrow.
        const now = (c: string) => /\b(tonight|today|now|this evening)\b/i.test(c) && !/\b(tomorrow|morning)\b/i.test(c);
        if (a.dueDay === "tomorrow" && !a.due && own.some((c) => now(c) && !(start && HOLD.test(c)))) return false;
        if (hold) {
          // "Hold tonight's apixaban" is enough; "give apixaban" and "don't hold it" are the opposite.
          const ahead = (c: string) => a.dueDay !== "tomorrow" && /\b(tomorrow|in the morning|after the|later|on \w+day|once|when)\b/i.test(c);
          if (/\b(?:npo|nothing)\b.*\bafter\b/i.test(a.text) && /\b(until|till|ends?|eats|can eat)\b/i.test(p)) return false;
          const mine = clauses(p).filter((c) => shared(c, a.text).length > 0);
          if (!own.some((c) => HOLD.test(c) || NOT_GIVE.test(c) || /\bno\b/i.test(c))) return false;
          const direct = mine.some((c) => /\bno\s+(?:\w+\s+){0,2}\w+/i.test(c));
          return (HOLD.test(p) || direct || mine.some((c) => NOT_GIVE.test(c))) && !NOT_HOLD.test(p) && !mine.some((c) => GIVE.test(c) && !HOLD.test(c) && !NOT_GIVE.test(c) && !ahead(c)) && (!a.due || !times.length || onTime);
        }
        // Someone has to be called: "daughter will call us" and "daughter knows" are not it.
        if (taskKind(a.text) === "call" && !own.some((c) => /\b(call|ring|phone|page|tell|update|notify|inform|talk|speak|let)\b(?!\s+us\b)/i.test(c) && !/\b(?:will|wants? to|going to) (?:call|ring|phone)\b/i.test(c))) return false;
        // Checking potassium is not giving it.
        if (give && own.every((c) => /\b(check|recheck|level|draw|follow)\b/i.test(c) && !GIVE.test(c))) return false;
        // "40 of potassium" for "20 mEq" was heard wrong.
        if (!own.length || !onTime || own.some((c) => FINISHED.test(/^follow/i.test(a.text) && /\b(?:follow|chase|look for)\b/i.test(p) ? c.replace(/\b(?:was|were) (?:sent|drawn|taken|collected)\b/gi, " ") : c))) return false;
        const heard = own.flatMap(dosesIn);
        if (doses.length && heard.length && !heard.some((d) => doses.includes(d))) return false;
        // "Prednisone 60" with no unit.
        const plain = own.flatMap((c) => numbersIn(c.replace(/\b(?:room|rm|bed|in)\s+\d{3,4}\b/gi, " ")));
        if (doses.length && !heard.length && plain.length && !numbersIn(a.text).some((n) => plain.includes(n))) return false;
        const names = keyWords(a.text);
        const none = (c: string) => [...c.matchAll(/\bno\s+(?:more\s+)?([a-z-]+)/gi)].some((m) => [...keyWords(m[1])].some((w) => names.has(w)));
        if ((give || start) && own.some(none)) return false;
        if (own.some((c) => RESULT.test(c) && !/\bif\b/i.test(p)) && !RESULT.test(a.text)) return false;
        // A medicine on hold until it starts again: only the part about the start counts.
        const told = start ? own.filter((c) => GIVE.test(c) || !HOLD.test(c)) : own;
        return told.length > 0 && !told.some((c) => (SAYS_NO.test(c) && !SAYS_NO.test(a.text)) || (HOLD.test(c) && !HOLD.test(a.text)));
      });
    } else {
      const w = signed.watch[Number(k.id.split("-")[1])];
      // A Watcher with no plan: the one taking over says they know there is none, or that they asked.
      if (w.by === "app") return { ...k, said: /\b(no|without|missing|isn't a|not a)\b[^.]{0,20}\bplans?\b|\bask(ed|ing)?\b[^.]{0,20}\b(day team|dr\.? )/i.test(text) };
      said = parts.some((p, i) => saysPlan(p, parts[i + 1] ?? "", w));
    }
    return { ...k, said };
  });
}

/**
 * The condition with its cut-off in the right direction, and what to do with its dose. "Under 3.5, do nothing",
 * "under 3.5, give 80" and "3.5 or higher, give 40" do not count. The call may come in the next sentence.
 */
function saysPlan(p: string, next: string, w: { if: string; then: string }): boolean {
  // The condition and what to do, each on its own: "right foot" for "left foot", "platelets" for "red cells", "labetalol" for "hydralazine".
  const start = p.search(/\b(?:give|transfuse|call|page|tell|notify|get|start|restart|hold|stop|skip|check|recheck|repeat|bolus|put|send|order)\b/i);
  const comma = p.search(/[,:]\s/);
  const last = [...p.matchAll(/\b(?:under|below|over|above|than|[<>]=?)\s*\d+(?:\.\d+)?/gi)].pop();
  const at = Math.max(last ? last.index! + last[0].length : 0, 0) || [start, comma].filter((x) => x > 0).sort((x, y) => x - y)[0] || 0;
  const [head, todo] = at ? [p.slice(0, at), p.slice(at)] : [p, p];
  // Every one named must be in the plan: "diastolic under 90 or lactate over 4" is wrong for "systolic", with lactate right.
  if (!covers(w.if, head) || (at && !covers(w.then, todo))) return false;
  const named = medicinesIn(todo);
  if (at && named.length && medicinesIn(w.then).length && !named.some((m) => medicinesIn(w.then).includes(m))) return false;
  if (at && HOLD.test(todo) && !HOLD.test(w.then)) return false;
  // "K under 3.5" names the cut-off without the word potassium.
  const cut = limitsIn(w.if);
  if ((!shared(p, w.if).length && !(cut.length && /\bk\b/i.test(p) && cut.every((x) => limitsIn(p).includes(x)))) || (SAYS_NO.test(p) && !SAYS_NO.test(`${w.if} ${w.then}`))) return false;
  const nums = numbersIn(p);
  const want = limitsIn(w.if);
  const heard = limitsIn(p);
  if (want.length ? !want.every((x) => nums.includes(Number(x.split(" ")[1]))) : numbersIn(w.if).length > 0 && !numbersIn(w.if).some((n) => nums.includes(n))) return false;
  // "If potassium is 3.5": below or above?
  if (want.length && !want.every((x) => heard.includes(x))) return false;
  if (want.some((x) => !heard.includes(x) && heard.some((y) => y.split(" ")[1] === x.split(" ")[1]))) return false;
  const both = `${p} ${CALLS.test(next) && !/\bif\b/i.test(next) ? next : ""}`;
  // "If systolic is over 180, hold hydralazine 10" for "give".
  if (clauses(p).some((c) => HOLD.test(c) && shared(c, w.then).length > 0) && !HOLD.test(`${w.if} ${w.then}`)) return false;
  // "40 mg" for "40 mEq".
  const units = dosesIn(w.then);
  if (dosesIn(both).some((d) => !units.includes(d) && units.some((u) => u.split(" ")[0] === d.split(" ")[0]))) return false;
  const doses = [...w.then.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(?:mg|mcg|g|meq|units?|ml|l|liters?|tabs?|tablets?|puffs?)\b/gi)].map((m) => Number(m[1].replace(/,/g, "")));
  if (!doses.every((d) => numbersIn(both).includes(d))) return false;
  if (CALLS.test(w.then) && !CALLS.test(both)) return false;
  // Who to call: "call the family" is not "call cardiology". Any doctor will do when the plan names the night doctor.
  const who = keyWords(w.then.match(new RegExp(`${CALLS.source}(.*)$`, "i"))?.[2]?.split(/\b(?:to|and|for|about|with)\b/i)[0] ?? "");
  if (who.size && ![...who].some((x) => keyWords(both).has(x)) && !(/\b(doctor|night team|physician|provider)\b/i.test(w.then) && (!/\bDr\.? [A-Z]/.test(w.then) || /\bnight (?:doctor|team)\b/i.test(w.then)) && /\b(doctor|dr|night team|physician|provider)\b/i.test(both))) return false;
  // A word of what to do that is not just the condition said again.
  const cond = keyWords(w.if);
  // "Call infectious disease" says it, without "to review the antibiotic".
  const act = [...keyWords(CALLS.test(w.then) ? w.then.replace(/\bto (?:review|discuss|ask|talk)\b.*$/i, "") : w.then)].filter((x) => !cond.has(x));
  const rest = act.filter((x) => !who.has(x));
  return !rest.length || doses.length > 0 || shared(both, w.then).filter((x) => rest.includes(x)).length / rest.length >= 0.5;
}
