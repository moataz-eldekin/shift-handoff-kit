/**
 * Tiny JSON file store under app/data/ (gitignored). No database to install.
 *
 *   data/accounts.json       the admin and provider logins (hashed passwords)
 *   data/handoffs/<id>.json  one file per patient (chart, what was read, facts, severity, draft, both signatures, log, API calls)
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "./config";
import { hashPassword } from "./password";
import type { Handoff, Provider, ProviderProfile, StoredAccount, User } from "./types";

const HANDOFFS_DIR = path.join(DATA_DIR, "handoffs");
const SAFE_ID = /^[a-zA-Z0-9-]+$/;

// One write lock shared by every route in this Node process, so parallel
// requests never overwrite each other's changes.
const globalLock = globalThis as unknown as { __handoffLock?: Promise<unknown> };
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = globalLock.__handoffLock ?? Promise.resolve();
  const next = prev.then(fn, fn);
  globalLock.__handoffLock = next.catch(() => undefined);
  return next;
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2));
  await fs.rename(tmp, file);
}

// ---------- Accounts (admin + providers) ----------

const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");
const DEFAULT_PASSWORD = "change-me";

/** First run: one admin (from ADMIN_EMAIL / ADMIN_PASSWORD) and two demo providers: one hands over, one takes over. */
function seedAccounts(): StoredAccount[] {
  const now = new Date().toISOString();
  const adminEmail = (process.env.ADMIN_EMAIL ?? "").trim().toLowerCase() || "admin@example.com";
  const adminPassword = (process.env.ADMIN_PASSWORD ?? "").trim() || DEFAULT_PASSWORD;
  if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
    console.warn(`[auth] ADMIN_EMAIL or ADMIN_PASSWORD is not set. Created admin ${adminEmail} with the default password. Change it.`);
  }
  console.warn("[auth] Created demo providers dr.rivera@example.com (day) and dr.hale@example.com (night) with password change-me. Change or delete them in /admin.");
  return [
    { id: randomUUID(), role: "admin", email: adminEmail, name: "Admin", createdAt: now, passwordHash: hashPassword(adminPassword) },
    {
      id: randomUUID(),
      role: "provider",
      email: "dr.rivera@example.com",
      name: "Elena Rivera",
      credentials: "MD",
      specialty: "Hospital Medicine, days",
      npi: "1234567893",
      createdAt: now,
      passwordHash: hashPassword(DEFAULT_PASSWORD),
    },
    {
      id: randomUUID(),
      role: "provider",
      email: "dr.hale@example.com",
      name: "Marcus Hale",
      credentials: "MD",
      specialty: "Hospital Medicine, nights",
      createdAt: now,
      passwordHash: hashPassword(DEFAULT_PASSWORD),
    },
  ];
}

async function readAccounts(): Promise<StoredAccount[]> {
  const existing = await readJson<StoredAccount[]>(ACCOUNTS_FILE);
  if (existing) return existing;
  return withLock(async () => {
    const again = await readJson<StoredAccount[]>(ACCOUNTS_FILE);
    if (again) return again;
    const seeded = seedAccounts();
    await writeJson(ACCOUNTS_FILE, seeded);
    return seeded;
  });
}

function toUser({ passwordHash: _hash, ...user }: StoredAccount): User {
  void _hash;
  return user;
}

export async function findAccountByEmail(email: string): Promise<StoredAccount | undefined> {
  const e = email.trim().toLowerCase();
  return (await readAccounts()).find((a) => a.email === e);
}

export async function getUser(id: string): Promise<User | undefined> {
  const account = (await readAccounts()).find((a) => a.id === id);
  return account ? toUser(account) : undefined;
}

export async function listProviders(): Promise<Provider[]> {
  return (await readAccounts()).filter((a) => a.role === "provider").map((a) => toUser(a) as Provider);
}

export async function getProvider(id: string): Promise<Provider | undefined> {
  return (await listProviders()).find((p) => p.id === id);
}

export type ProviderInput = ProviderProfile & { name: string; email: string };

export async function createProvider(input: ProviderInput, password: string): Promise<Provider | { error: string }> {
  await readAccounts(); // make sure the seed exists first
  return withLock(async () => {
    const accounts = (await readJson<StoredAccount[]>(ACCOUNTS_FILE)) ?? [];
    if (accounts.some((a) => a.email === input.email)) return { error: "An account with that email already exists." };
    const account: StoredAccount = {
      ...input,
      id: randomUUID(),
      role: "provider",
      createdAt: new Date().toISOString(),
      passwordHash: hashPassword(password),
    };
    await writeJson(ACCOUNTS_FILE, [...accounts, account]);
    return toUser(account) as Provider;
  });
}

export async function updateProvider(id: string, input: ProviderInput): Promise<Provider | { error: string } | undefined> {
  return withLock(async () => {
    const accounts = (await readJson<StoredAccount[]>(ACCOUNTS_FILE)) ?? [];
    const index = accounts.findIndex((a) => a.id === id && a.role === "provider");
    if (index === -1) return undefined;
    if (accounts.some((a) => a.email === input.email && a.id !== id)) return { error: "An account with that email already exists." };
    accounts[index] = { ...accounts[index], ...input };
    await writeJson(ACCOUNTS_FILE, accounts);
    return toUser(accounts[index]) as Provider;
  });
}

export async function setPassword(id: string, password: string): Promise<boolean> {
  return withLock(async () => {
    const accounts = (await readJson<StoredAccount[]>(ACCOUNTS_FILE)) ?? [];
    const account = accounts.find((a) => a.id === id);
    if (!account) return false;
    account.passwordHash = hashPassword(password);
    await writeJson(ACCOUNTS_FILE, accounts);
    return true;
  });
}

/** Removes the provider's login. Their patients stay and show as "former provider". */
export async function deleteProvider(id: string): Promise<boolean> {
  return withLock(async () => {
    const accounts = (await readJson<StoredAccount[]>(ACCOUNTS_FILE)) ?? [];
    const remaining = accounts.filter((a) => !(a.id === id && a.role === "provider"));
    if (remaining.length === accounts.length) return false;
    await writeJson(ACCOUNTS_FILE, remaining);
    return true;
  });
}

// ---------- Handoffs ----------

function handoffFile(id: string): string {
  if (!SAFE_ID.test(id)) throw new Error("Invalid handoff id");
  return path.join(HANDOFFS_DIR, `${id}.json`);
}

export async function listHandoffs(): Promise<Handoff[]> {
  let files: string[] = [];
  try {
    files = await fs.readdir(HANDOFFS_DIR);
  } catch {
    return [];
  }
  const all = await Promise.all(files.filter((f) => f.endsWith(".json")).map((f) => readJson<Handoff>(path.join(HANDOFFS_DIR, f))));
  return all.filter((m): m is Handoff => Boolean(m)).sort((a, b) => a.patient.room.localeCompare(b.patient.room, undefined, { numeric: true }));
}

export async function getHandoff(id: string): Promise<Handoff | undefined> {
  if (!SAFE_ID.test(id)) return undefined;
  return readJson<Handoff>(handoffFile(id));
}

export async function saveHandoff(handoff: Handoff): Promise<void> {
  await withLock(async () => {
    await writeJson(handoffFile(handoff.id), handoff);
  });
}

/** Read-modify-write under the lock. Returns the updated handoff. */
export async function updateHandoff(id: string, change: (handoff: Handoff) => Handoff | void): Promise<Handoff> {
  return withLock(async () => {
    const handoff = await readJson<Handoff>(handoffFile(id));
    if (!handoff) throw new Error("Handoff not found");
    const next = change(handoff) ?? handoff;
    next.updatedAt = new Date().toISOString();
    await writeJson(handoffFile(id), next);
    return next;
  });
}

export async function deleteHandoff(id: string): Promise<void> {
  await withLock(async () => {
    await fs.rm(handoffFile(id), { force: true });
  });
}
