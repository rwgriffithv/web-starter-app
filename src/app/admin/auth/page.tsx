import { Header } from "@/components/header";
import { getAuthSettings, type AuthSettings } from "@/lib/auth-client";
import { logOptionalFailure } from "@/lib/observability";
import { AuthSettingsForm } from "./auth-settings-form";

export default async function AdminAuthPage() {
  let authSettings: AuthSettings | null = null;
  try {
    authSettings = await getAuthSettings();
  } catch (error) {
    logOptionalFailure("auth settings read", error);
    authSettings = null;
  }

  return (
    <>
      <Header title="Auth Settings" description="Runtime auth policy (token lifetimes, password minimum, rate limits)." />
      {authSettings ? (
        <>
          <p style={{ fontSize: "0.85rem", color: "var(--color-muted)", marginBottom: "1rem" }}>
            Changes apply immediately to newly issued tokens and new login attempts;
            already-issued tokens keep the lifetimes they were minted with.
          </p>
          <AuthSettingsForm authSettings={authSettings} />
        </>
      ) : (
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>Auth service unavailable.</p>
      )}
    </>
  );
}
