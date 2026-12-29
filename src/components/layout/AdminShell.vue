<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import MediaBackground, {
  type BackgroundPollTarget,
} from "@/features/media/components/MediaBackground.vue";
import type { BackgroundDeliveryView } from "@/lib/media-delivery";
import type { MediaManifest } from "@/lib/media-manifest";
import { fetchAdminBackgrounds } from "@/features/admin/api";
import { buildBackgroundView } from "@/features/site/background";

const DESKTOP_MEDIA = "(min-width: 900px)";

const route = useRoute();
const open = ref<boolean | null>(null);
const isDesktop = ref(false);
const closeButtonRef = ref<HTMLButtonElement | null>(null);
const toggleRef = ref<HTMLButtonElement | null>(null);
let mediaQuery: MediaQueryList | null = null;
let wasDrawerOpen = false;

const links = [
  { to: "/admin", label: "Dashboard" },
  { to: "/admin/users", label: "Users" },
  { to: "/admin/sessions", label: "Sessions" },
  { to: "/admin/auth", label: "Auth" },
  { to: "/admin/media", label: "Media" },
  { to: "/admin/media/library", label: "Library" },
  { to: "/admin/speech", label: "Speech" },
  { to: "/admin/messages", label: "Messages" },
  { to: "/admin/settings", label: "Settings" },
] as const;

const expanded = computed(() => open.value ?? isDesktop.value);
const drawerOpen = computed(() => expanded.value && !isDesktop.value);

const background = ref<BackgroundDeliveryView | null>(null);
const backgroundMediaId = ref<string | null>(null);
const backgroundCapability = ref<string | null>(null);
let backgroundController: AbortController | null = null;
let disposed = false;

function updateDesktop(): void {
  if (mediaQuery) isDesktop.value = mediaQuery.matches;
}

function closeOnNavigate(): void {
  if (!isDesktop.value) open.value = false;
}

function closeMenu(): void {
  open.value = false;
  if (isDesktop.value) void nextTick(() => toggleRef.value?.focus());
}

function onSidebarKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape" && drawerOpen.value) closeMenu();
}

watch(
  drawerOpen,
  (isOpen) => {
    void nextTick(() => {
      if (isOpen) {
        closeButtonRef.value?.focus();
      } else if (wasDrawerOpen) {
        toggleRef.value?.focus();
      }
      wasDrawerOpen = isOpen;
    });
  },
  { flush: "post" },
);

function clearBackground(): void {
  background.value = null;
  backgroundMediaId.value = null;
  backgroundCapability.value = null;
}

function applyBackground(
  admin: {
    mediaId: string;
    manifest: MediaManifest;
    capability?: string;
  } | null,
): void {
  if (!admin || !admin.capability) {
    clearBackground();
    return;
  }
  const view = buildBackgroundView(admin.manifest, admin.mediaId, {
    visibility: "private",
    capability: admin.capability,
  });
  if (!view) {
    clearBackground();
    return;
  }
  background.value = view;
  backgroundMediaId.value = admin.mediaId;
  backgroundCapability.value = admin.capability;
}

async function loadBackground(): Promise<void> {
  backgroundController?.abort();
  backgroundController = new AbortController();
  try {
    const { admin } = await fetchAdminBackgrounds(backgroundController.signal);
    if (disposed) return;
    applyBackground(admin);
  } catch {
    if (disposed) return;
    clearBackground();
  }
}

const backgroundPoll = computed<BackgroundPollTarget | undefined>(() => {
  const mediaId = backgroundMediaId.value;
  const capability = backgroundCapability.value;
  if (!mediaId || !capability) return undefined;
  return { mediaId, urlScope: { visibility: "private", capability } };
});

onMounted(() => {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    mediaQuery = window.matchMedia(DESKTOP_MEDIA);
    updateDesktop();
    mediaQuery.addEventListener("change", updateDesktop);
  }
  void loadBackground();
});

onBeforeUnmount(() => {
  disposed = true;
  backgroundController?.abort();
  backgroundController = null;
  if (mediaQuery) mediaQuery.removeEventListener("change", updateDesktop);
  mediaQuery = null;
});
</script>

<template>
  <MediaBackground v-if="background" :view="background" :poll="backgroundPoll" />
  <div class="admin-layout" data-hydrated="true">
    <div class="admin-drawer">
      <button
        v-if="drawerOpen"
        type="button"
        class="admin-scrim"
        aria-label="Dismiss admin menu"
        @click="closeMenu"
      />
      <aside
        id="admin-sidebar"
        class="admin-sidebar"
        :data-open="open === null ? undefined : open"
        aria-label="Admin panel"
        @keydown="onSidebarKeydown"
      >
        <div class="admin-sidebar-head">
          <h2>Admin Panel</h2>
          <button
            ref="closeButtonRef"
            type="button"
            class="admin-sidebar-close"
            aria-label="Close admin menu"
            @click="closeMenu"
          >
            ×
          </button>
        </div>
        <RouterLink class="admin-sidebar-back" to="/" @click="closeOnNavigate">
          ← Back to Site
        </RouterLink>
        <nav class="admin-sidebar-nav" aria-label="Admin sections">
          <RouterLink
            v-for="link in links"
            :key="link.to"
            :to="link.to"
            :class="{ active: route.path === link.to }"
            @click="closeOnNavigate"
          >
            {{ link.label }}
          </RouterLink>
        </nav>
      </aside>
    </div>
    <main class="admin-main" :inert="drawerOpen ? true : undefined">
      <button
        ref="toggleRef"
        type="button"
        class="btn btn-outline admin-sidebar-toggle"
        :aria-expanded="expanded"
        aria-controls="admin-sidebar"
        @click="open = !expanded"
      >
        <span aria-hidden="true">☰</span> Admin menu
      </button>
      <slot />
    </main>
  </div>
</template>
