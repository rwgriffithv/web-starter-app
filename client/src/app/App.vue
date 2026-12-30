<script setup lang="ts">
import { computed, onBeforeUnmount, onErrorCaptured, onMounted, ref, shallowRef } from "vue";
import { RouterLink, RouterView, useRoute } from "vue-router";
import SiteHeader from "@/components/layout/SiteHeader.vue";
import SiteFooter from "@/components/layout/SiteFooter.vue";
import AdminShell from "@/components/layout/AdminShell.vue";
import MessagesLayoutShell from "@/features/messages/components/MessagesLayoutShell.vue";
import ErrorView from "@/components/ui/ErrorView.vue";
import { useAuthStore } from "@/features/auth/store";
import { useSiteStore } from "@/features/site/store";

const route = useRoute();
const auth = useAuthStore();
const site = useSiteStore();
const capturedError = shallowRef<Error | null>(null);
const renderKey = ref(0);

const isAdminLayout = computed(() => route.meta.layout === "admin");
const isMessagesLayout = computed(() => route.meta.layout === "messages");
const authUnavailableLink = computed(() =>
  route.path === "/auth-unavailable"
    ? "/auth-unavailable"
    : { path: "/auth-unavailable", query: { redirect: route.fullPath } },
);

onErrorCaptured((error) => {
  capturedError.value = error instanceof Error ? error : new Error(String(error));
  return false;
});

function retry(): void {
  capturedError.value = null;
  renderKey.value += 1;
}

function refreshSession(): void {
  void auth.refresh();
}

function onVisibility(): void {
  if (document.visibilityState === "visible") refreshSession();
}

function onOnline(): void {
  refreshSession();
}

onMounted(() => {
  void site.load();
  void auth.refresh();
  window.addEventListener("pageshow", refreshSession);
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisibility);
});

onBeforeUnmount(() => {
  window.removeEventListener("pageshow", refreshSession);
  window.removeEventListener("online", onOnline);
  document.removeEventListener("visibilitychange", onVisibility);
});
</script>

<template>
  <SiteHeader />
  <div v-if="auth.unavailable" class="session-unavailable-notice" role="status">
    <div class="container session-unavailable-inner">
      <span>Session checks are temporarily unavailable. This view may be out of date.</span>
      <RouterLink :to="authUnavailableLink">Retry session check</RouterLink>
    </div>
  </div>
  <div class="site-body">
    <ErrorView v-if="capturedError" :error="capturedError" @retry="retry" />
    <AdminShell v-else-if="isAdminLayout" :key="renderKey">
      <RouterView />
    </AdminShell>
    <template v-else>
      <div v-if="isMessagesLayout" class="messages-layout">
        <MessagesLayoutShell :key="renderKey" />
      </div>
      <RouterView v-else :key="renderKey" />
    </template>
    <div v-if="auth.user" class="user-overlay">
      <div class="container">
        <span class="user-marker"> User: <strong>{{ auth.user.username }}</strong> </span>
      </div>
    </div>
  </div>
  <SiteFooter />
</template>

<style scoped>
.session-unavailable-notice {
  border-bottom: 1px solid var(--color-warning-border);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-size: var(--text-sm);
}

.session-unavailable-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-4);
  padding-top: var(--space-2);
  padding-bottom: var(--space-2);
}

.session-unavailable-inner a {
  font-weight: 600;
  white-space: nowrap;
}
</style>
