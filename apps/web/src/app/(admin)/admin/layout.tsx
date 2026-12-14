import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "./admin.css";
import { getAdminNavCounts } from "@/app/actions/admin-nav";
import { AdminShell } from "@/components/admin/shell/admin-shell";
import { AdminInbox } from "@/components/admin/admin-inbox";
import { OneSignalPushOptIn } from "@/components/OneSignalPushOptIn";
import { ADMIN_THEME_COOKIE, parseAdminTheme } from "@/lib/admin-theme";
import { createClient } from "@/utils/supabase/server";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  viewportFit: "cover",
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const [{ data: { user } }, cookieStore, counts] = await Promise.all([
    supabase.auth.getUser(),
    cookies(),
    getAdminNavCounts().catch(() => ({})),
  ]);
  const theme = parseAdminTheme(cookieStore.get(ADMIN_THEME_COOKIE)?.value);

  return (
    <div data-theme={theme} className="admin-layout min-h-dvh font-sans text-sm antialiased">
      <AdminShell
        counts={counts}
        email={user?.email ?? null}
        theme={theme}
        topActions={user ? (
          <>
            <AdminInbox key={user.id} userId={user.id} />
            <OneSignalPushOptIn userId={user.id} appearance="admin" />
          </>
        ) : null}
      >
        {children}
      </AdminShell>
    </div>
  );
}
