import path from "node:path";

/** Local JSON store for accounts, handoffs and API call logs (gitignored). */
export const DATA_DIR = path.join(process.cwd(), "data");

/** Sample patients shipped with the kit. */
export const TEST_DATA_DIR = path.join(process.cwd(), "test-data");

/** Size limit for a pasted chart: one day of one patient. Text to JSON reads it in one request ($0.05). */
export const MAX_CHART_CHARS = 24_000;

/** The handoff M1 writes: at most this many words per part. */
export const MAX_SUMMARY_WORDS = 90;
export const MAX_ACTION_WORDS = 25;
export const MAX_WATCH_WORDS = 60;

export type SullyConfig = {
  accountId: string;
  apiKey: string;
  baseUrl: string;
  demo: boolean;
};

/** Reads Sully settings from .env.local. Without an API key the app runs in demo mode. */
export function getSullyConfig(): SullyConfig {
  const apiKey = (process.env.SULLY_API_KEY ?? "").trim();
  const accountId = (process.env.SULLY_ACCOUNT_ID ?? "").trim();
  const baseUrl = ((process.env.SULLY_API_BASE_URL ?? "").trim() || "https://api.sully.ai").replace(/\/+$/, "");
  return { accountId, apiKey, baseUrl, demo: apiKey === "" };
}

export function isDemoMode(): boolean {
  return getSullyConfig().demo;
}
