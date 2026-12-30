<script setup lang="ts">
import type {
  ImageDecoding,
  ImageFetchPriority,
  ImageLoading,
  PictureImageView,
} from "@/lib/media-delivery";

const props = withDefaults(
  defineProps<{
    picture: PictureImageView;
    alt: string;
    loading?: ImageLoading;
    decoding?: ImageDecoding;
    fetchPriority?: ImageFetchPriority | undefined;
  }>(),
  {
    loading: "lazy",
    decoding: "async",
  },
);
</script>

<template>
  <picture>
    <source
      v-for="source in props.picture.sources"
      :key="`${source.type}:${source.srcSet}`"
      :type="source.type"
      :srcset="source.srcSet"
      :sizes="source.sizes"
    />
    <img
      :src="props.picture.img.src"
      :srcset="props.picture.img.srcSet"
      :sizes="props.picture.img.sizes"
      :width="props.picture.img.width"
      :height="props.picture.img.height"
      :loading="props.loading"
      :decoding="props.decoding"
      :fetchpriority="props.fetchPriority"
      :alt="props.alt"
    />
  </picture>
</template>
