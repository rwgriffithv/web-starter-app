<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from "vue";
import { RouterView } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { useMessagesLayoutStore } from "../store";
import MessagesLayout from "./MessagesLayout.vue";

const auth = useAuthStore();
const layout = useMessagesLayoutStore();

function reload(): void {
  void layout.load();
}

onMounted(reload);

watch(() => auth.user?.sub ?? null, reload);

onBeforeUnmount(() => {
  layout.reset();
});
</script>

<template>
  <MessagesLayout :moderation-status="layout.moderationStatus" @updated="reload">
    <RouterView />
  </MessagesLayout>
</template>
