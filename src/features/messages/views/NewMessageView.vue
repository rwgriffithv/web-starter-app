<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { fetchNewMessageData } from "../api";
import CreateConversationForm from "../components/CreateConversationForm.vue";
import MessageNav from "../components/MessageNav.vue";
import SendDirectForm from "../components/SendDirectForm.vue";
import { isAbortError, messageActionErrorMessage } from "../errors";
import { useMessagesLayoutState } from "../layout";
import type { NewMessageData } from "../types";

const auth = useAuthStore();
const layout = useMessagesLayoutState();
const route = useRoute();

const data = shallowRef<NewMessageData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
let controller: AbortController | null = null;

const mode = computed<"direct" | "group">(() =>
  route.query.type === "group" ? "group" : "direct",
);
const configured = computed(() => layout.configured.value && data.value?.configured !== false);

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  error.value = null;
  if (!auth.user) {
    data.value = null;
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const result = await fetchNewMessageData(mode.value, current.signal);
    if (current.signal.aborted) return;
    data.value = result;
  } catch (caught) {
    if (current.signal.aborted || isAbortError(caught)) return;
    error.value = messageActionErrorMessage(caught);
    data.value = null;
  } finally {
    if (controller === current) {
      loading.value = false;
      controller = null;
    }
  }
}

watch(
  () => [auth.user?.sub ?? null, mode.value],
  () => {
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});
</script>

<template>
  <main class="page">
    <div class="container message-container">
      <h1>New conversation</h1>
      <template v-if="!auth.user">
        <p>Sign in to start a conversation.</p>
        <RouterLink to="/login" class="btn btn-primary">Sign in</RouterLink>
      </template>
      <template v-else>
        <MessageNav back />
        <p v-if="!configured">Messages are not configured for this deployment.</p>
        <p v-else-if="loading" class="message-loading" role="status">Loading…</p>
        <p v-else-if="error">{{ error }}</p>
        <template v-else-if="data">
          <nav class="message-create-tabs" aria-label="Conversation mode">
            <RouterLink
              to="/messages/new"
              class="message-create-tab"
              :aria-current="mode === 'direct' ? 'page' : undefined"
            >
              Direct message
            </RouterLink>
            <RouterLink
              to="/messages/new?type=group"
              class="message-create-tab"
              :aria-current="mode === 'group' ? 'page' : undefined"
            >
              Group
            </RouterLink>
          </nav>
          <template v-if="mode === 'direct'">
            <p class="message-help">
              Message one or more people. This starts a fresh conversation each time.
            </p>
            <p class="message-help">
              Open an existing conversation to continue it. Duplicate direct messages with the same
              recipients remain separate conversations.
            </p>
            <p class="message-help">
              Notifications are controlled by each recipient's email preferences and verified
              address; senders have no per-message notification control.
            </p>
            <section class="message-section" aria-labelledby="new-conversation-heading">
              <h2 id="new-conversation-heading">Start a direct message</h2>
              <SendDirectForm :viewer-ready="data.viewerReady" />
            </section>
          </template>
          <template v-else>
            <p class="message-help">
              Create a named group using an available group type and its configured rules.
            </p>
            <section class="message-section" aria-labelledby="create-group-heading">
              <h2 id="create-group-heading">Create a group</h2>
              <p v-if="(data.catalog?.groups ?? []).length === 0" class="message-empty">
                No group types are configured.
              </p>
              <CreateConversationForm
                v-else
                :groups="data.catalog?.groups ?? []"
                :default-member-limit="data.groupMemberCap ?? undefined"
              />
            </section>
          </template>
        </template>
      </template>
    </div>
  </main>
</template>
