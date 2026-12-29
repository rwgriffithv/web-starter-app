<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { fetchInboxList } from "../api";
import MessageNav from "../components/MessageNav.vue";
import {
  INVALID_PAGE_LINK_MESSAGE,
  isAbortError,
  isInvalidPageLinkError,
  messageActionErrorMessage,
} from "../errors";
import { toDisplayLabelMap, toInboxListRowView } from "../format";
import { useMessagesLayoutState } from "../layout";
import {
  inboxHref,
  nextHrefFor,
  normalizeInboxState,
  parseCursorStack,
  previousHrefFor,
  startOverHrefFor,
  topCursor,
} from "../pagination";
import type { InboxListData } from "../types";

const auth = useAuthStore();
const layout = useMessagesLayoutState();
const route = useRoute();

const data = shallowRef<InboxListData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const invalidLink = ref(false);
let controller: AbortController | null = null;

const state = computed(() => normalizeInboxState(route.query.state));
const parsedStack = computed(() => parseCursorStack(route.query.cursor));
const stack = computed(() => (parsedStack.value.valid ? parsedStack.value.stack : []));
const configured = computed(() => layout.configured.value && data.value?.configured !== false);

const rows = computed(() => {
  if (!data.value) return [];
  const labels = toDisplayLabelMap(data.value.labels);
  return data.value.items.map((item) => toInboxListRowView(item, labels));
});

const nextHref = computed(() => {
  if (data.value?.nextCursor === undefined) return null;
  return nextHrefFor("/messages/inbox", state.value, stack.value, data.value.nextCursor);
});
const previousHref = computed(() => previousHrefFor("/messages/inbox", state.value, stack.value));
const startOverHref = computed(() => startOverHrefFor("/messages/inbox", state.value));

const toggleHref = computed(() => inboxHref(state.value === "archived" ? "active" : "archived"));
const reloadHref = computed(() => inboxHref(state.value, stack.value));

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  error.value = null;
  if (!auth.user) {
    data.value = null;
    loading.value = false;
    invalidLink.value = false;
    return;
  }
  const parsed = parseCursorStack(route.query.cursor);
  if (!parsed.valid) {
    data.value = null;
    loading.value = false;
    invalidLink.value = true;
    return;
  }
  invalidLink.value = false;
  loading.value = true;
  try {
    const cursor = topCursor(parsed.stack);
    const result = await fetchInboxList(
      {
        state: state.value,
        ...(cursor === undefined ? {} : { cursor }),
      },
      current.signal,
    );
    if (current.signal.aborted) return;
    data.value = result;
  } catch (caught) {
    if (current.signal.aborted || isAbortError(caught)) return;
    if (isInvalidPageLinkError(caught)) {
      invalidLink.value = true;
      data.value = null;
      return;
    }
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
  () => [auth.user?.sub ?? null, route.fullPath],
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
      <h1>Messages</h1>
      <template v-if="!auth.user">
        <p>Sign in to view your messages.</p>
        <RouterLink to="/login" class="btn btn-primary">Sign in</RouterLink>
      </template>
      <template v-else>
        <MessageNav back />
        <p v-if="!configured">Messages are not configured for this deployment.</p>
        <p v-else-if="loading" class="message-loading" role="status">Loading messages…</p>
        <template v-else-if="invalidLink">
          <p>{{ INVALID_PAGE_LINK_MESSAGE }}</p>
          <RouterLink :to="startOverHref">Start over</RouterLink>
        </template>
        <template v-else-if="error">
          <p>Messages are unavailable right now.</p>
          <RouterLink :to="reloadHref">Reload</RouterLink>
        </template>
        <section v-else-if="data" aria-labelledby="inbox-heading" class="message-section">
          <h2 id="inbox-heading">{{ state === "archived" ? "Archived" : "Inbox" }}</h2>
          <p class="message-help">
            <RouterLink :to="toggleHref">
              {{ state === "archived" ? "Back to inbox" : "View archived messages" }}
            </RouterLink>
          </p>
          <p v-if="rows.length === 0" class="message-empty">
            {{ state === "archived" ? "No archived messages." : "No messages." }}
          </p>
          <ul v-else class="message-list">
            <li v-for="row in rows" :key="row.id" class="message-card">
              <RouterLink
                :to="`/messages/inbox/${encodeURIComponent(row.id)}`"
                class="message-card-link"
              >
                <span class="message-meta">
                  <span class="message-sender">{{ row.senderLabel }}</span>
                  <span v-if="row.senderAdmin" class="badge badge-admin">Admin</span>
                  <span class="badge badge-guest">{{ row.stateLabel }}</span>
                </span>
                <strong v-if="row.unread" class="message-subject">{{ row.subject }}</strong>
                <span v-else class="message-subject">{{ row.subject }}</span>
                <span class="message-meta-line">{{ row.kind }} · {{ row.createdAtLabel }}</span>
              </RouterLink>
            </li>
          </ul>
          <nav
            v-if="nextHref !== null || previousHref !== null"
            class="message-pagination"
            aria-label="Pagination"
          >
            <RouterLink v-if="previousHref !== null" :to="previousHref">Previous</RouterLink>
            <RouterLink v-if="nextHref !== null" :to="nextHref">Next</RouterLink>
            <RouterLink v-if="stack.length > 0" :to="startOverHref">Start over</RouterLink>
          </nav>
        </section>
      </template>
    </div>
  </main>
</template>
