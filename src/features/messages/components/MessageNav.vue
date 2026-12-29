<script setup lang="ts">
defineProps<{ back?: boolean }>();
</script>

<template>
  <nav class="message-shortcuts" aria-label="Message shortcuts">
    <RouterLink v-if="back" to="/messages">← Messages</RouterLink>
    <RouterLink to="/messages/settings">Settings</RouterLink>
    <span class="message-shortcuts-label">Under the hood:</span>
    <RouterLink to="/messages/inbox">Inbox</RouterLink>
    <RouterLink to="/messages/outbox">Outbox</RouterLink>
    <RouterLink to="/messages/new">Send form</RouterLink>
  </nav>
</template>
