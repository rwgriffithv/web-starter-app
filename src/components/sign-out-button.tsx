"use client";

import { useFormStatus } from "react-dom";
import { logout } from "@/app/login/actions";

function SubmitButton() {
  const { pending } = useFormStatus();

  return (
    <button type="submit" className="btn btn-outline" disabled={pending}>
      {pending ? "Signing out..." : "Sign Out"}
    </button>
  );
}

/** Header session action: occupies the same slot the Sign In button does. */
export function SignOutButton() {
  return (
    <form action={logout}>
      <SubmitButton />
    </form>
  );
}
