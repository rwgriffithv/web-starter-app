import type { ImageDecoding, ImageLoading, PictureImageView } from "@/lib/media-delivery";

export interface MediaPictureProps {
  picture: PictureImageView;
  alt: string;
  loading?: ImageLoading;
  decoding?: ImageDecoding;
  className?: string;
}

/**
 * Server-first responsive picture: ordered <source> formats (AVIF → WebP)
 * followed by the <img> fallback (JPEG) with width descriptors and sizes.
 */
export function MediaPicture({
  picture,
  alt,
  loading = "lazy",
  decoding = "async",
  className,
}: MediaPictureProps) {
  return (
    <picture className={className}>
      {picture.sources.map((source) => (
        <source
          key={`${source.type}:${source.srcSet}`}
          type={source.type}
          srcSet={source.srcSet}
          sizes={source.sizes}
        />
      ))}
      <img
        src={picture.img.src}
        srcSet={picture.img.srcSet}
        sizes={picture.img.sizes}
        width={picture.img.width}
        height={picture.img.height}
        loading={loading}
        decoding={decoding}
        alt={alt}
      />
    </picture>
  );
}
