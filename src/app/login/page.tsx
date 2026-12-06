import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/auth";
import { LoginForm } from "./login-form";

export default async function LoginPage() {
  // Only admins bounce to /admin. A signed-in guest must see the form (or
  // the admin layout would redirect straight back here, looping forever).
  if (await isAdmin()) redirect("/admin");

  return (
    <div className="login-page">
      <div className="login-card">
        <h1>Sign In</h1>
        <p>Sign in to your account.</p>
        <LoginForm />
      </div>
    </div>
  );
}
