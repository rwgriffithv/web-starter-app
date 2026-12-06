"use server";

import { redirect } from "next/navigation";
import { AuthServiceError, login as authLogin } from "@/lib/auth-client";
import { destroySession, forwardedClientIp, setSessionCookies } from "@/lib/auth";

interface LoginState { error?: string }

export async function login(prevState: LoginState | null, formData: FormData): Promise<LoginState> {
  const username = formData.get("username");
  const password = formData.get("password");
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    return { error: "Invalid username or password." };
  }

  let pair;
  try {
    pair = await authLogin(username, password, await forwardedClientIp());
  } catch (error) {
    if (error instanceof AuthServiceError) {
      if (error.status === 429) {
        return { error: "Too many sign-in attempts. Please try again shortly." };
      }
      if (error.status === 403 && error.message === "account_banned") {
        return { error: "This account is banned. Please contact an administrator." };
      }
      if (error.status === 403) {
        return { error: "This account is disabled." };
      }
      if (error.status === 401) {
        return { error: "Invalid username or password." };
      }
    }
    return { error: "Sign-in is unavailable right now. Please try again later." };
  }

  await setSessionCookies(pair);
  redirect("/admin");
}

export async function logout(): Promise<never> {
  await destroySession();
  redirect("/login");
}
