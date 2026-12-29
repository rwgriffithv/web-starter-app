<script setup lang="ts">
import { computed, onBeforeUnmount, onErrorCaptured, onMounted, ref, shallowRef } from "vue";
import { RouterView, useRoute } from "vue-router";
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
