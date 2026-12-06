import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  pickImageVariantFile,
  setBackground,
  type BackgroundKind,
} from "@/lib/backgrounds";
import { deleteMedia, getMediaSettings, uploadMedia } from "@/lib/media-client";

export async function POST(request: Request): Promise<NextResponse> {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const target = url.searchParams.get("target");
  if (target !== "home" && target !== "admin") {
    return NextResponse.json({ error: "invalid_target" }, { status: 400 });
  }

  const contentType = request.headers.get("content-type") ?? "application/octet-stream";
  if (!contentType.startsWith("image/") && !contentType.startsWith("video/")) {
    return NextResponse.json({ error: "only images and videos are allowed" }, { status: 415 });
  }
  if (!request.body) {
    return NextResponse.json({ error: "missing_body" }, { status: 400 });
  }

  const filename = url.searchParams.get("filename") || "background";
  const settings = await getMediaSettings().catch(() => null);

  try {
    // The media server sniffs the real type; restrict it to what a background
    // can render before anything is committed to storage.
    const media = await uploadMedia(request.body, {
      filename,
      contentType,
      visibility: target === "admin" ? "private" : "public",
      allowedKinds: ["image", "video"],
    });
    if (media.kind !== "image" && media.kind !== "video") {
      await deleteMedia(media.id, true).catch(() => undefined);
      return NextResponse.json({ error: "only images and videos are allowed" }, { status: 415 });
    }

    const kind: BackgroundKind = media.kind;
    const file =
      kind === "image"
        ? (pickImageVariantFile(settings?.variants ?? []) ?? `original.${media.ext}`)
        : `original.${media.ext}`;
    try {
      await setBackground(target === "home" ? HOME_BACKGROUND_KEY : ADMIN_BACKGROUND_KEY, {
        hash: media.id,
        file,
        kind,
        mime: media.mime,
      });
    } catch (error) {
      // Never leave media behind when the reference cannot be written.
      await deleteMedia(media.id, true).catch(() => undefined);
      throw error;
    }

    revalidatePath("/");
    revalidatePath("/admin");
    revalidatePath("/admin/settings");
    return NextResponse.json({ hash: media.id, file, kind, mime: media.mime });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "upload_failed" },
      { status: 502 },
    );
  }
}
