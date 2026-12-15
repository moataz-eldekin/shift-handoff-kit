import { TopBar } from "@/components/TopBar";
import { getCurrentUser } from "@/lib/auth";
import { isDemoMode } from "@/lib/config";

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  return (
    <>
      <TopBar demo={isDemoMode()} user={user} />
      <main className="flex flex-1 flex-col">{children}</main>
      <footer className="print:hidden mx-auto w-full max-w-[1200px] px-6 py-10 text-[14px] text-graphite">
        Built on Sully Text to JSON and Sully M1. Plain code decides which entries are still true and scores the vital signs; M1 can raise the severity, never lower it. Plain code checks every handoff both ways: that nothing open it read is left out, and that the numbers, medicines and plans are in the chart. One clinician signs, the next reads it back and accepts. It does not replace talking to each other. Not medical advice.
      </footer>
    </>
  );
}
