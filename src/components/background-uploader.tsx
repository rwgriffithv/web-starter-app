"use client";

import type { MediaPickerTagPage } from "@/lib/media-admin-types";
import type { MediaPickerBrowseResult } from "@/lib/media-admin-types";
import type { MediaPickerTarget } from "@/lib/media-admin-types";
import { MediaPicker } from "./media-picker";

export interface BackgroundUploaderProps {
  target: MediaPickerTarget;
  accept: string;
  initialBrowse?: MediaPickerBrowseResult | null;
  initialBrowseUnavailable?: boolean;
  initialTags?: MediaPickerTagPage | null;
  initialTagsUnavailable?: boolean;
}

/** Background target integration of the reusable Upload/Browse media picker. */
export function BackgroundUploader({
  target,
  accept,
  initialBrowse = null,
  initialBrowseUnavailable = false,
  initialTags = null,
  initialTagsUnavailable = false,
}: BackgroundUploaderProps) {
  return (
    <MediaPicker
      target={target}
      accept={accept}
      initialBrowse={initialBrowse}
      initialBrowseUnavailable={initialBrowseUnavailable}
      initialTags={initialTags}
      initialTagsUnavailable={initialTagsUnavailable}
    />
  );
}
