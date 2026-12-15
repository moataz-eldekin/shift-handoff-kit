// Shared types used by the server and the browser.

export type Credential = "MD" | "DO" | "NP" | "PA" | "RN" | "Other";

/** admin manages accounts; provider hands over and takes over patients. */
export type Role = "admin" | "provider";

export type ProviderProfile = {
  credentials: Credential;
  specialty: string;
  npi?: string;
};

/** A logged-in account as the app sees it (never includes the password hash). */
export type User = {
  id: string;
  role: Role;
  email: string;
  name: string;
  createdAt: string;
} & Partial<ProviderProfile>;

/** A provider account: a user with a profile. */
export type Provider = User & ProviderProfile & { role: "provider" };

/** What is saved in data/accounts.json. */
export type StoredAccount = User & { passwordHash: string };

/** A friendly error that is safe to show in the UI. */
export type AppError = {
  title: string;
  message: string;
  status?: number | null;
  code?: string;
  requestId?: string;
};

/** One request made to Sully, recorded for the developer panel. */
export type ApiCall = {
  id: string;
  label: string;
  method: string;
  path: string;
  requestHeaders: Record<string, string>;
  requestBody?: string; // truncated for display
  status: number | null;
  ok: boolean;
  latencyMs: number;
  requestId?: string;
  responsePreview?: string;
  error?: string;
  curl: string;
  demo: boolean;
  note?: string;
  usage?: { promptTokens: number; completionTokens: number };
  at: string;
};

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

// ---------- The chart ----------

/**
 * One line of the chart: a list item or a sentence. `C4` = the 4th.
 * `time` is when it was written ("15:10"): the item's own time, or the time of the note it is in.
 */
export type ChartLine = {
  id: string;
  n: number;
  section: string;
  text: string;
  heading?: boolean;
  time?: string;
  /** The note it is in ("Progress note, Dr. Rivera"). */
  note?: string;
  /** An order line. Orders and notes are weighed the same: the newest entry wins. */
  order?: boolean;
  /** Plain code: this sentence was already in an earlier note word for word, so it counts as that old. */
  copiedFrom?: string;
};

// ---------- Step 2: what Text to JSON read ----------

/**
 * problem   an active problem or diagnosis
 * task      something to do: a lab to draw, a call to make, a medicine to give once
 * pending   a test that was sent and has no result yet
 * plan      an if/then plan: "if potassium is below 3.5, give 40 mEq"
 * medicine  a medicine to hold, stop, start or change
 * diet      what the patient may eat ("NPO after midnight", "regular diet")
 * allergy   an allergy
 * code      a code status
 */
export type FactKind = "problem" | "task" | "pending" | "plan" | "medicine" | "diet" | "allergy" | "code";

/**
 * open        true now: it belongs in the handoff
 * done        a later line says it was done or resulted: it drops off
 * superseded  a newer line replaced it
 * excluded    it is about another patient
 */
export type FactState = "open" | "done" | "superseded" | "excluded";

export type CodeStatus = "full_code" | "dnr" | "dni" | "dnr_dni" | "comfort_care" | "limited";

export type Fact = {
  /** `F3` = the 3rd. */
  id: string;
  kind: FactKind;
  /** Short plain text ("basic metabolic panel", "if potassium is below 3.5, give 40 mEq by mouth"). */
  text: string;
  line: string;
  /** Other lines that say the same thing. */
  also: string[];
  quote: string | null;
  /** True when the quote was found word for word in its line. */
  found: boolean;
  state: FactState;
  /** The line that closed or replaced it. */
  by?: string;
  /** Tasks: when it is due ("22:00"), and the day. */
  due?: string;
  dueDay?: "today" | "tomorrow";
  /** Tasks: who does it, as written. */
  owner?: string;
  /** Plans. */
  if?: string;
  then?: string;
  /** Problems: the reason the patient is in the hospital. */
  main?: boolean;
  trend?: "new" | "worse" | "same" | "better";
  /** Medicines. */
  action?: "hold" | "stop" | "start" | "continue" | "change";
  /** A stop for later ("at 23:00", "after tonight's dose"): the medicine runs until then. */
  until?: boolean;
  /** Starts later than it was written: "NPO after midnight", "restart apixaban tomorrow". It never replaces what holds until then. */
  later?: boolean;
  code?: CodeStatus;
};

/**
 * code_status    the code status changed, or an order and a note disagree
 * medicine       two entries disagree about a medicine
 * copied         a line was copied forward from an older note and no longer holds
 * other_patient  a line names another patient
 * done_unsure    a task may be done, but plain code could not confirm it
 * overdue        an open task was due before the handoff
 * unread         a line looks like something to do, and no fact was read from it
 * no_plan        a Watcher or Unstable patient with no if/then plan written
 * no_vitals      no vitals in the last few hours
 * no_code        no code status in the chart
 */
export type FlagKind = "code_status" | "medicine" | "copied" | "other_patient" | "done_unsure" | "overdue" | "unread" | "no_plan" | "no_vitals" | "no_code";
export type Flag = { id: string; kind: FlagKind; text: string; lines: string[] };

// ---------- Step 3: severity ----------

/** I-PASS illness severity. */
export type Severity = "stable" | "watcher" | "unstable";

export type Vitals = {
  line: string;
  time: string;
  rr?: number;
  spo2?: number;
  oxygen: boolean;
  oxygenText?: string;
  systolic?: number;
  diastolic?: number;
  hr?: number;
  tempC?: number;
  tempText?: string;
  alert?: boolean;
  mental?: string;
};

/** `time` is set when this value is older than the score: the last vital signs line did not give it. */
export type ScorePart = { name: string; value: string; points: number; time?: string };
/** `lines`: every vital signs line a value came from. */
export type Score = { total: number; parts: ScorePart[]; missing: string[]; line: string; lines: string[]; time: string; scale2: boolean };

export type SeverityReason = { level: Severity; rule: string; text: string; lines: string[]; source: "rule" | "m1" };
export type SeverityResult = {
  level: Severity;
  /** What plain code decided before M1 looked. */
  plain: Severity;
  /** What M1 said. It can raise the level, never lower it. */
  m1?: Severity;
  reasons: SeverityReason[];
  score?: Score;
  earlier?: Score;
};

// ---------- Steps 4 and 5: the handoff and its checks ----------

export type SummaryItem = { text: string; facts: string[]; cites: string[] };
export type ActionItem = { text: string; due: string; dueDay?: "today" | "tomorrow"; owner: string; facts: string[]; cites: string[]; by?: "clinician" };
export type WatchItem = { if: string; then: string; facts: string[]; cites: string[]; by?: "app" | "clinician" };

export type HandoffContent = { summary: SummaryItem[]; actions: ActionItem[]; watch: WatchItem[] };

export type CheckId = "tasks" | "pending" | "plans" | "problems" | "medicines_held" | "invented_plan" | "numbers" | "medicines" | "doses" | "conditions" | "old" | "times" | "cites" | "length" | "severity";
export type Issue = { check: CheckId; text: string };
export type CheckResult = { id: CheckId; side: "missing" | "extra" | "form"; label: string; pass: boolean; detail: string };

export type Draft = HandoffContent & {
  /** What the checks found in the first attempt, when the one rewrite fixed it. */
  fixed?: string[];
  checks: CheckResult[];
  issues: Issue[];
  /** 1 = M1's first try passed, 2 = after the one rewrite. */
  attempts: number;
  passed: boolean;
};

export type Read = {
  facts: Fact[];
  flags: Flag[];
  severity: SeverityResult;
  codeStatus?: Fact;
  allergies: Fact[];
  /** "88 to 92%" and its line, when the chart sets a lower oxygen target. */
  oxygenTarget?: { text: string; line: string };
  draft: Draft;
  /** Text to JSON's output (cached by key). */
  raw: unknown;
  /** M1's JSON for the kept attempt (the eval saves it to replay the sample in demo mode). */
  m1?: unknown;
  draftKey?: string;
  key: string;
  at: string;
};

export type RunInfo = { tasks: number; level: Severity; passed: boolean; flags: number };

export type Step<T> = {
  status: "idle" | "running" | "done" | "error";
  startedAt?: string;
  finishedAt?: string;
  progress?: string;
  result?: T;
  error?: AppError;
};

// ---------- Step 6: two signatures ----------

/** What the outgoing clinician signed: the edited handoff, and the flags they checked. */
export type Signed = HandoffContent & {
  severity: Severity;
  edited: boolean;
  /** Open items the clinician left out, after being told. */
  leftOut: string[];
  flagsChecked: string[];
  /** Checks M1's draft still failed when it was signed. The clinician taking over sees them. */
  failed?: string[];
  note: string;
  by: string;
  byId: string;
  at: string;
};

/** One thing the incoming clinician must say back. */
export type KeyPoint = { id: string; label: string; kind: "severity" | "code" | "allergy" | "task" | "plan"; said: boolean; ticked?: boolean };

export type Accepted = { readback: string; points: KeyPoint[]; question: string; by: string; byId: string; at: string };

export type LogEntry = { at: string; by: string; text: string };

// ---------- Patients ----------

export type Handoff = {
  id: string;
  createdAt: string;
  updatedAt: string;
  demo: boolean;
  /** The outgoing clinician. */
  provider: Pick<Provider, "id" | "name" | "credentials" | "specialty">;
  patient: { name: string; age?: number; sex?: string; room: string; reason: string };
  /** The day of the chart and the time of the handoff, as local text: no time zones. */
  date: string;
  handoffAt: string;
  chartText: string;
  chart: ChartLine[];
  sample?: string;
  sourceName: string;
  read?: Read;
  /** Reading, severity and the draft. */
  run: Step<RunInfo>;
  signed?: Signed;
  accepted?: Accepted;
  log: LogEntry[];
  calls: ApiCall[];
};
