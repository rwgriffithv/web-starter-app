<script setup lang="ts">
import { RouterView } from "vue-router";
import { provideMessagesLayout, useMessagesLayout } from "../layout";
import MessagesLayout from "./MessagesLayout.vue";

const layout = useMessagesLayout();
provideMessagesLayout(layout);
const { moderationStatus, load } = layout;
</script>

<template>
  <MessagesLayout :moderation-status="moderationStatus" @updated="load">
    <RouterView />
  </MessagesLayout>
</template>
