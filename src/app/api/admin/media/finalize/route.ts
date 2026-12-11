import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { pickImageVariantFile } from "@/lib/backgrounds";
import { isRecord, isString } from "@/lib/guards";
import {
  getMediaAsset,
  getMediaReference,
  getMediaSettings,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
  putMediaReference,
} from "@/lib/media-client";
import { libraryReferenceKey } from "@/lib/media-library";
import { logOriginRejection, logServerFailure } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";

const MEDIA_ID_PATTERN = /^[a-f0-9]{64}$/;

interface FinalizeBody {
  assetId: string;
  target: "library";
}

function parseBody(raw: unknown): FinalizeBody | null {
  if (!isRecord(raw)) return null;
  if (!isString(raw.assetId) || !MEDIA_ID_PATTERN.test(raw.assetId)) return null;
  if (raw.target !== "library") return null;
  return { assetId: raw.assetId, target: "library" };
}

async function targetAlreadyPointsAt(
  namespace: string,
  key: string,
  assetId: string,
): Promise<boolean> {
  try {
    const { ref } = await getMediaReference(namespace, key, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    return ref.assetId === assetId;
  } catch (error) {
    if (error instanceof MediaServiceError && error.status === 404) return false;
    throw error;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (isCrossOriginRequest(request)) {
    logOriginRejection("library finalize", request);
    return NextResponse.json({ error: "cross_origin_request" }, { status: 403 });
  }

  const body = parseBody(await request.json().catch(() => null));
  if (!body) {
    return NextResponse.json({ error: "invalid_request_body" }, { status: 400 });
  }

  try {
    const asset = await getMediaAsset(body.assetId, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
    if (asset.visibility !== "private" || (asset.kind !== "image" && asset.kind !== "video")) {
      return NextResponse.json({ error: "invalid_asset" }, { status: 422 });
    }

    const namespace = mediaReferenceNamespace();
    const key = libraryReferenceKey(asset.id);
    if (await targetAlreadyPointsAt(namespace, key, asset.id)) {
      revalidatePath("/admin/media/library");
      return NextResponse.json({ success: true, key });
    }
    if (asset.referenced) {
      return NextResponse.json({ error: "asset_already_referenced" }, { status: 409 });
    }

    let file = `original.${asset.ext}`;
    if (asset.kind === "image") {
      const settings = await getMediaSettings();
      file = pickImageVariantFile(settings.variants) ?? file;
    }

    await putMediaReference(namespace, key, asset.id, {
      file,
      kind: asset.kind,
      mime: asset.mime,
    });
    revalidatePath("/admin/media/library");
    return NextResponse.json({ success: true, key });
  } catch (error) {
    if (error instanceof MediaServiceError && error.status === 404) {
      return NextResponse.json({ error: "asset_not_found" }, { status: 404 });
    }
    logServerFailure("library finalize", error);
    return NextResponse.json({ error: "finalize_failed" }, { status: 502 });
  }
}
