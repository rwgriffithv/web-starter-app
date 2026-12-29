<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import MediaBackground from "@/features/media/components/MediaBackground.vue";
import { useAdminBackgroundStore } from "@/features/media/store";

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
const adminBackground = useAdminBackgroundStore();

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

onMounted(() => {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    mediaQuery = window.matchMedia(DESKTOP_MEDIA);
    updateDesktop();
    mediaQuery.addEventListener("change", updateDesktop);
  }
  void adminBackground.load();
});

onBeforeUnmount(() => {
  adminBackground.reset();
  if (mediaQuery) mediaQuery.removeEventListener("change", updateDesktop);
  mediaQuery = null;
});
</script>

<template>
  <MediaBackground
    v-if="adminBackground.view"
    :view="adminBackground.view"
    :poll="adminBackground.poll"
  />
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
