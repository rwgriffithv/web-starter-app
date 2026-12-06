import { cookies } from "next/headers";
import crypto from "crypto";
import { getUserById, type User } from "./db";
import { getConfig } from "./config";

const SESSION_COOKIE = "session";
export const SESSION_TTL_SECONDS = 8 * 60 * 60;

interface Session {
  userId: number;
  exp: number;
}

function signSession(payload: string): string {
  const secret = getConfig().sessionSecret;
  const hmac = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${hmac}`;
}

function verifySession(token: string): Session | null {
  const lastDot = token.lastIndexOf(".");
  if (lastDot === -1) return null;
  const payload = token.slice(0, lastDot);
  const signature = token.slice(lastDot + 1);
  const secret = getConfig().sessionSecret;
  const hmac = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  if (hmac.length !== signature.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(hmac), Buffer.from(signature))) return null;
  try {
    const session = JSON.parse(payload) as Partial<Session>;
    if (typeof session.userId !== "number" || typeof session.exp !== "number") return null;
    if (session.exp <= Math.floor(Date.now() / 1000)) return null;
    return { userId: session.userId, exp: session.exp };
  } catch {
    return null;
  }
}

async function parseSession(): Promise<Session | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySession(token);
}

export async function getCurrentUser(): Promise<User | null> {
  const session = await parseSession();
  if (!session) return null;
  return getUserById(session.userId) ?? null;
}

export async function isAdmin(): Promise<boolean> {
  const user = await getCurrentUser();
  return user?.role === "admin";
}

export function createSession(user: User): string {
  const session: Session = {
    userId: user.id,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  return signSession(JSON.stringify(session));
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
}
