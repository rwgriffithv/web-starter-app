import { redirect } from "next/navigation";
import Link from "next/link";
import { MediaBackground } from "@/components/media-background";
import { ADMIN_BACKGROUND_KEY, getBackground } from "@/lib/backgrounds";
import { getSessionToken, isAdmin } from "@/lib/auth";
import { privateBackgroundView } from "@/lib/private-backgrounds";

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
      <div className="admin-layout">
        <aside className="admin-sidebar">
          <h2>Admin Panel</h2>
          <Link href="/" style={{ opacity: 0.6 }}>&larr; Back to Site</Link>
          <Link href="/admin">Dashboard</Link>
          <Link href="/admin/users">Users</Link>
          <Link href="/admin/sessions">Sessions</Link>
          <Link href="/admin/auth">Auth</Link>
          <Link href="/admin/media">Media</Link>
          <Link href="/admin/media/library">Library</Link>
          <Link href="/admin/speech">Speech</Link>
          <Link href="/admin/settings">Settings</Link>
        </aside>
        <main className="admin-main">{children}</main>
      </div>
    </>
  );
}
