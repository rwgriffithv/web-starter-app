"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import {
  AuthServiceError,
  BannedLoginError,
  configuredClientId,
  login as authLogin,
} from "@/lib/auth-client";
import { destroySession, forwardedClientIp, setSessionCookie } from "@/lib/auth";
import { getUserRole } from "@/lib/db";

interface LoginState { error?: string }

function bannedLoginMessage(bannedUntil: number | null): string {
  if (bannedUntil === null) {
    return "This account is banned. Please contact an administrator.";
  }
  const date = new Date(bannedUntil * 1000);
  if (Number.isNaN(date.getTime())) {
    return "This account is banned. Please contact an administrator.";
  }
  return `This account is banned until ${date.toISOString().slice(0, 10)}. Please contact an administrator.`;
}

export async function login(_prevState: LoginState | null, formData: FormData): Promise<LoginState> {
  const username = formData.get("username");
  const password = formData.get("password");
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    return { error: "Invalid username or password." };
  }

  let result;
  try {
    result = await authLogin(
      username,
      password,
      configuredClientId(),
      await forwardedClientIp(),
    );
  } catch (error) {
    if (error instanceof AuthServiceError) {
      if (error.status === 429) {
        return { error: "Too many sign-in attempts. Please try again shortly." };
      }
      if (error.status === 503 && error.message === "password_busy") {
        return { error: "Sign-in is busy right now. Please try again shortly." };
      }
      if (error.status === 400 && error.message === "password_too_long") {
        return { error: "That password is too long. Please enter a shorter password." };
      }
      if (error instanceof BannedLoginError) {
        return { error: bannedLoginMessage(error.bannedUntil) };
      }
      if (error.status === 403 && error.message === "account_banned") {
        return { error: "This account is banned. Please contact an administrator." };
      }
      if (error.status === 403) {
        return { error: "This account is disabled." };
      }
      if (error.status === 401 && error.message === "invalid_client") {
        return { error: "Sign-in is not configured for this app. Contact an administrator." };
      }
      if (error.status === 401) {
        return { error: "Invalid username or password." };
      }
    }
    return { error: "Sign-in is unavailable right now. Please try again later." };
  }

  await setSessionCookie(result.sessionToken, result.session.absoluteExpiresAt);
  // The root layout renders the signed-in identity and navigation. Invalidate
  // the client router cache so the post-login page does not reuse the
  // signed-out layout from the login page.
  revalidatePath("/", "layout");
  // Admins land in the dashboard; everyone else returns to the site, where the
  // header shows their account and a sign-out action.
  redirect(getUserRole(result.user.sub) === "admin" ? "/admin" : "/");
}

export async function logout(): Promise<never> {
  await destroySession();
  // Drop the signed-in layout from the client router cache before navigating
  // back to the public page; the session cookie is already cleared.
  revalidatePath("/", "layout");
  redirect("/");
}
