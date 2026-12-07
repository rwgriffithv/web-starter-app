"use client";

import { usePathname } from "next/navigation";
import { useFormStatus } from "react-dom";
import { logout } from "@/app/login/actions";

interface UserNavProps {
  username: string;
}

function SignOutButton() {
  const { pending } = useFormStatus();

  return (
    <button type="submit" className="link-button" disabled={pending}>
      {pending ? "Signing out..." : "Sign Out"}
    </button>
  );
}

/**
 * Session controls for the site header: the signed-in username replaces the
 * Sign In link, with a sign-out action beside it.
 *
 * Rendered on every page, but hidden on /admin - the admin dashboard owns its
 * own chrome and deliberately has no sign-out control (it lives here instead).
 */
export function UserNav({ username }: UserNavProps) {
  const pathname = usePathname();
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return null;

  return (
    <>
      <span className="user-name">{username}</span>
      <form action={logout}>
        <SignOutButton />
      </form>
    </>
  );
}
