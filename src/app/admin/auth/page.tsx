import { Header } from "@/components/header";
import { getAuthSettings, type AuthSettings } from "@/lib/auth-client";
import { logServerFailure } from "@/lib/observability";
import { AuthSettingsForm } from "./auth-settings-form";

export default async function AdminAuthPage() {
  let authSettings: AuthSettings | null = null;
  try {
    authSettings = await getAuthSettings();
  } catch (error) {
    logServerFailure("auth settings read", error);
    authSettings = null;
  }

  return (
    <>
      <Header title="Auth Settings" description="Runtime auth policy (session/token lifetimes, password minimum, clock skew)." />
      {authSettings ? (
        <>
          <p style={{ fontSize: "0.85rem", color: "var(--color-muted)", marginBottom: "1rem" }}>
            Changes apply immediately to new logins and newly minted tokens;
            existing sessions and tokens keep the lifetimes they were issued with.
          </p>
          <AuthSettingsForm authSettings={authSettings} />
        </>
      ) : (
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>Auth service unavailable.</p>
      )}
    </>
  );
}
