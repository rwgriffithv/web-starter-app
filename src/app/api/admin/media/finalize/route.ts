import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { isRecord, isString } from "@/lib/guards";
import {
  MEDIA_PICKER_ALLOWED_KINDS,
  MEDIA_PICKER_TARGET_KEY,
  MEDIA_PICKER_TARGET_VISIBILITY,
  type MediaPickerTarget,
} from "@/lib/media-admin-types";
import {
  deleteMedia,
  deleteMediaReference,
  getMediaAsset,
  getMediaReference,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
  mediaServiceErrorCode,
  putMediaReference,
  type MediaMetadata,
  type MediaReferenceResponse,
} from "@/lib/media-client";
import {
  parsePickerTargetOption,
  parseTagIdList,
  parseVisibilityOption,
} from "@/lib/media-input";
import { libraryReferenceKey } from "@/lib/media-library";
import {
  MEDIA_ID_PATTERN,
  type MediaKind,
  type MediaVisibility,
} from "@/lib/media-manifest";
import { logOriginRejection, logServerFailure } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";

interface LibraryFinalizeBody {
  assetId: string;
  target: "library";
  visibility: MediaVisibility;
  tagIds: string[];
}

interface PickerFinalizeBody {
  assetId: string;
  target: MediaPickerTarget;
  tagIds: string[];
}

type FinalizeBody = LibraryFinalizeBody | PickerFinalizeBody;

const LIBRARY_KINDS: readonly MediaKind[] = ["image", "video", "audio"];

class FinalizeError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "FinalizeError";
    this.status = status;
    this.code = code;
  }
}

type ParsedBody =
  | { ok: true; body: FinalizeBody }
  | { ok: false; status: number; error: string };

function parseBody(raw: unknown): ParsedBody {
  if (!isRecord(raw)) {
    return { ok: false, status: 400, error: "invalid_request_body" };
  }
  if (!isString(raw.assetId) || !MEDIA_ID_PATTERN.test(raw.assetId)) {
    return { ok: false, status: 400, error: "invalid_request_body" };
  }
  const parsedTags = parseTagIdList(raw.tagIds, { required: false });
  if (!parsedTags.ok) {
    return { ok: false, status: 400, error: parsedTags.code };
  }
  if (raw.target === "library") {
    const visibility = parseVisibilityOption(raw.visibility);
    if (!visibility) {
      return { ok: false, status: 400, error: "invalid_visibility" };
    }
    return {
      ok: true,
      body: {
        assetId: raw.assetId,
        target: "library",
        visibility,
        tagIds: parsedTags.tagIds,
      },
    };
  }
  const target = parsePickerTargetOption(raw.target);
  if (!target) {
    return { ok: false, status: 400, error: "invalid_request_body" };
  }
  return {
    ok: true,
    body: { assetId: raw.assetId, target, tagIds: parsedTags.tagIds },
  };
}

function logFinalizeFailure(operation: string, error: unknown): void {
  if (error instanceof MediaServiceError) {
    const detail = error.timedOut
      ? "media service timeout"
      : `media service request failed (${error.status})`;
    logServerFailure(operation, new Error(detail));
    return;
  }
  logServerFailure(operation, new Error(error instanceof Error ? error.name : "error"));
}

async function fetchAssetOrThrow(assetId: string): Promise<MediaMetadata> {
  try {
    return await getMediaAsset(assetId, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof MediaServiceError && error.status === 404) {
      throw new FinalizeError(404, "asset_not_found");
    }
    throw error;
  }
}

async function readReferenceOrNull(
  namespace: string,
  key: string,
): Promise<MediaReferenceResponse | null> {
  try {
    return await getMediaReference(namespace, key, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof MediaServiceError && error.status === 404) return null;
    throw error;
  }
}

function referencePointsAt(
  response: MediaReferenceResponse | null,
  namespace: string,
  key: string,
  assetId: string,
  visibility: MediaVisibility,
  allowedKinds: readonly MediaKind[],
): boolean {
  return (
    response !== null &&
    response.ref.namespace === namespace &&
    response.ref.key === key &&
    response.ref.assetId === assetId &&
    response.asset.id === assetId &&
    response.asset.visibility === visibility &&
    allowedKinds.includes(response.asset.kind)
  );
}

function sameTagIds(current: readonly { id: string }[], desired: readonly string[]): boolean {
  if (current.length !== desired.length) return false;
  const ids = new Set(current.map((tag) => tag.id));
  return desired.every((id) => ids.has(id));
}

function revalidateLibraryPaths(): void {
  revalidatePath("/admin/media/library");
  revalidatePath("/admin/media");
}

function revalidatePickerPaths(): void {
  revalidatePath("/admin/media");
  revalidatePath("/admin/media/library");
  revalidatePath("/");
  revalidatePath("/admin");
}

async function finalizeLibrary(body: LibraryFinalizeBody): Promise<NextResponse> {
  const asset = await fetchAssetOrThrow(body.assetId);
  const libraryKind = LIBRARY_KINDS.includes(asset.kind);
  if (asset.visibility !== body.visibility || !libraryKind) {
    throw new FinalizeError(422, "invalid_asset");
  }

  const namespace = mediaReferenceNamespace();
  const key = libraryReferenceKey(asset.id);
  const existing = await readReferenceOrNull(namespace, key);
  if (referencePointsAt(existing, namespace, key, asset.id, body.visibility, LIBRARY_KINDS)) {
    revalidateLibraryPaths();
    return NextResponse.json({ success: true, key });
  }
  if (asset.referenced) {
    throw new FinalizeError(409, "asset_already_referenced");
  }

  try {
    await putMediaReference(namespace, key, asset.id, {}, body.tagIds);
  } catch (error) {
    // Best-effort cleanup of the just-uploaded unreferenced asset; retention
    // remains the fallback if this also fails.
    await deleteMedia(asset.id).catch(() => undefined);
    throw error;
  }
  revalidateLibraryPaths();
  return NextResponse.json({ success: true, key });
}

async function finalizePicker(body: PickerFinalizeBody): Promise<NextResponse> {
  const asset = await fetchAssetOrThrow(body.assetId);
  const visibility = MEDIA_PICKER_TARGET_VISIBILITY[body.target];
  if (asset.visibility !== visibility || !MEDIA_PICKER_ALLOWED_KINDS.includes(asset.kind)) {
    throw new FinalizeError(422, "invalid_asset");
  }

  const namespace = mediaReferenceNamespace();
  const libraryKey = libraryReferenceKey(asset.id);
  const targetKey = MEDIA_PICKER_TARGET_KEY[body.target];
  const [libraryRef, targetRef] = await Promise.all([
    readReferenceOrNull(namespace, libraryKey),
    readReferenceOrNull(namespace, targetKey),
  ]);
  const libraryMatches = referencePointsAt(
    libraryRef,
    namespace,
    libraryKey,
    asset.id,
    visibility,
    MEDIA_PICKER_ALLOWED_KINDS,
  );
  const targetMatches = referencePointsAt(
    targetRef,
    namespace,
    targetKey,
    asset.id,
    visibility,
    MEDIA_PICKER_ALLOWED_KINDS,
  );

  if (
    libraryMatches &&
    targetMatches &&
    libraryRef !== null &&
    sameTagIds(libraryRef.ref.tags, body.tagIds)
  ) {
    revalidatePickerPaths();
    return NextResponse.json({ success: true, key: targetKey });
  }
  if (asset.referenced) {
    throw new FinalizeError(409, "asset_already_referenced");
  }

  try {
    await putMediaReference(namespace, libraryKey, asset.id, {}, body.tagIds);
  } catch (error) {
    await deleteMedia(asset.id).catch(() => undefined);
    throw error;
  }

  try {
    await putMediaReference(namespace, targetKey, asset.id, {}, []);
  } catch (error) {
    // A timeout is ambiguous: the target write may have committed. Keep the
    // library reference created by this attempt so client reconciliation can
    // confirm both references; if the write did not commit, the library entry
    // remains for explicit removal instead of deleting underneath a possible
    // success.
    if (error instanceof MediaServiceError && error.timedOut) {
      throw error;
    }
    // Preserve the old target by leaving it untouched; remove only the library
    // reference and unreferenced asset created by this attempt. If removing the
    // library reference itself fails, report failure and leave that orphan for
    // explicit library-UI deletion instead of retrying/compensating.
    let removedLibraryReference = false;
    try {
      await deleteMediaReference(namespace, libraryKey);
      removedLibraryReference = true;
    } catch (cleanupError) {
      logFinalizeFailure("background finalize cleanup", cleanupError);
    }
    if (removedLibraryReference) {
      await deleteMedia(asset.id).catch(() => undefined);
    }
    throw error;
  }
  revalidatePickerPaths();
  return NextResponse.json({ success: true, key: targetKey });
}

function mediaErrorResponse(operation: string, error: MediaServiceError): NextResponse {
  if (error.timedOut) {
    return NextResponse.json({ error: "finalize_timeout" }, { status: 504 });
  }
  const code = mediaServiceErrorCode(error);
  if (
    code === "invalid_tags" ||
    code === "invalid_tag_id" ||
    code === "too_many_tags" ||
    code === "invalid_visibility"
  ) {
    return NextResponse.json({ error: code }, { status: 400 });
  }
  if (code === "rate_limited" || error.status === 429) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }
  if (code === "asset_already_referenced" || code === "asset_referenced") {
    return NextResponse.json({ error: "asset_already_referenced" }, { status: 409 });
  }
  if (code === "asset_not_found" || code === "reference_not_found") {
    return NextResponse.json({ error: "asset_not_found" }, { status: 404 });
  }
  logFinalizeFailure(operation, error);
  return NextResponse.json({ error: "finalize_failed" }, { status: 502 });
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (isCrossOriginRequest(request)) {
    logOriginRejection("library finalize", request);
    return NextResponse.json({ error: "cross_origin_request" }, { status: 403 });
  }

  const parsed = parseBody(await request.json().catch(() => null));
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  }

  try {
    return parsed.body.target === "library"
      ? await finalizeLibrary(parsed.body)
      : await finalizePicker(parsed.body);
  } catch (error) {
    if (error instanceof FinalizeError) {
      return NextResponse.json({ error: error.code }, { status: error.status });
    }
    if (error instanceof MediaServiceError) {
      return mediaErrorResponse(
        parsed.body.target === "library" ? "library finalize" : "background finalize",
        error,
      );
    }
    logFinalizeFailure(
      parsed.body.target === "library" ? "library finalize" : "background finalize",
      error,
    );
    return NextResponse.json({ error: "finalize_failed" }, { status: 502 });
  }
}
