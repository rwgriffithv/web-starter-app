import { redirect } from "next/navigation";
import { MediaBackground } from "@/components/media-background";
import { ADMIN_BACKGROUND_KEY, getBackground } from "@/lib/backgrounds";
import { getSessionToken, isAdmin } from "@/lib/auth";
import { privateBackgroundView } from "@/lib/private-backgrounds";
import { AdminShell } from "./admin-shell";

interface AdminLayoutProps {
  children: React.ReactNode;
}

export default async function AdminLayout({ children }: AdminLayoutProps) {
  if (!(await isAdmin())) redirect("/login");

  const background = await getBackground(ADMIN_BACKGROUND_KEY);
  const backgroundView = await privateBackgroundView(background, await getSessionToken());

  return (
    <>
      {backgroundView && (
        <MediaBackground
          view={backgroundView.view}
          poll={{ mediaId: backgroundView.mediaId, urlScope: backgroundView.urlScope }}
        />
      )}
      <AdminShell>{children}</AdminShell>
    </>
  );
}
