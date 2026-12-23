"use client";

import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { ErrorNotice } from "@/components/ui/ErrorNotice";
import { Field, Input } from "@/components/ui/Field";
import { asAppError, postJson } from "@/lib/client";
import type { AppError } from "@/lib/types";

/** The page to open after login: only one on this site. */
function afterLogin(next: string | null): string {
  try {
    const url = new URL(next ?? "/", window.location.origin);
    if (url.origin === window.location.origin) return url.href;
  } catch {
    // not a valid address
  }
  return "/";
}

export function LoginForm() {
  const next = useSearchParams().get("next");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await postJson("/api/auth/login", { email, password });
      // Load the page in full. A client-side move can reuse the redirect to /login that was cached before the login, and loop.
      window.location.assign(afterLogin(next));
    } catch (err) {
      setError(asAppError(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5 rounded-[16px] bg-paper p-6 md:p-10">
      <Field label="Email" htmlFor="email">
        <Input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input
          id="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </Field>
      {error ? <ErrorNotice error={error} /> : null}
      <Button type="submit" disabled={busy} className="w-full">
        {busy ? "Logging in..." : "Log in"}
      </Button>
    </form>
  );
}
