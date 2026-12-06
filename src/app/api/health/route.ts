import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export async function GET(): Promise<NextResponse> {
  try {
    const db = getDb();
    db.prepare("SELECT 1").get();
    return NextResponse.json({ status: "ok", database: "connected" });
  } catch {
    return NextResponse.json({ status: "error", database: "disconnected" }, { status: 503 });
  }
}
