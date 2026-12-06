"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getUserByUsername } from "@/lib/db";
import { createSession, destroySession, SESSION_TTL_SECONDS } from "@/lib/auth";
import { verifyPassword } from "@/lib/password";

interface LoginState { error?: string }

export async function login(prevState: LoginState | null, formData: FormData): Promise<LoginState> {
  const username = formData.get("username");
  const password = formData.get("password");
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    return { error: "Invalid username or password." };
  }

  const user = getUserByUsername(username);

  if (!user || !verifyPassword(password, user.password)) {
    return { error: "Invalid username or password." };
  }

  const store = await cookies();
  store.set("session", createSession(user), { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SESSION_TTL_SECONDS });

  redirect("/admin");
}

export async function logout() {
  await destroySession();
  redirect("/login");
}
