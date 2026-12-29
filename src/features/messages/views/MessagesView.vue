<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { fetchMessageGroups } from "../api";
import MessageNav from "../components/MessageNav.vue";
import {
  INVALID_PAGE_LINK_MESSAGE,
  isAbortError,
  isInvalidPageLinkError,
  messageActionErrorMessage,
} from "../errors";
import { formatUtcTimestamp, toGroupView } from "../format";
import { resolveGroupDisplayName } from "../labels";
import { useMessagesLayoutState } from "../layout";
import { nextCursorHref, parseCursorStack, previousCursorHref, topCursor } from "../pagination";
import type { GroupsListData } from "../types";

const auth = useAuthStore();
const layout = useMessagesLayoutState();
const route = useRoute();

const data = shallowRef<GroupsListData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const invalidLink = ref(false);
let controller: AbortController | null = null;

const parsedStack = computed(() => parseCursorStack(route.query.cursor));
const stack = computed(() => (parsedStack.value.valid ? parsedStack.value.stack : []));
const configured = computed(() => layout.configured.value && data.value?.configured !== false);

const rows = computed(() => {
  const catalog = data.value?.catalog;
  return (data.value?.groups ?? []).map((group) => ({
    view: toGroupView(group, resolveGroupDisplayName(group, catalog)),
    raw: group,
  }));
});

const nextHref = computed(() => {
  if (data.value?.nextCursor === undefined) return null;
  return nextCursorHref("/messages", stack.value, data.value.nextCursor);
});
const previousHref = computed(() => previousCursorHref("/messages", stack.value));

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
    const result = await fetchMessageGroups(cursor === undefined ? {} : { cursor }, current.signal);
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
        <p>Sign in to view your conversations.</p>
        <RouterLink to="/login" class="btn btn-primary">Sign in</RouterLink>
      </template>
      <template v-else>
        <MessageNav />
        <p v-if="!configured">Messages are not configured for this deployment.</p>
        <p v-else-if="loading" class="message-loading" role="status">Loading conversations…</p>
        <template v-else-if="invalidLink">
          <p>{{ INVALID_PAGE_LINK_MESSAGE }}</p>
          <RouterLink to="/messages">Start over</RouterLink>
        </template>
        <p v-else-if="error">{{ error }}</p>
        <template v-else-if="data">
          <p class="message-help">
            New conversation starts a direct message or group; open an existing conversation to
            continue it. Duplicate direct messages with the same participants remain separate
            conversations.
          </p>
          <p class="message-actions">
            <RouterLink to="/messages/new" class="btn btn-primary">New conversation</RouterLink>
          </p>
          <section class="message-section" aria-labelledby="conversations-heading">
            <h2 id="conversations-heading">Your conversations</h2>
            <p v-if="rows.length === 0" class="message-empty">No conversations yet.</p>
            <ul v-else class="message-list">
              <li v-for="row in rows" :key="row.view.id" class="message-card">
                <RouterLink
                  :to="`/messages/${encodeURIComponent(row.view.id)}`"
                  class="message-card-link"
                >
                  <span class="message-meta">
                    <span class="message-sender">{{ row.view.displayName }}</span>
                    <span class="badge badge-guest">{{ row.view.protectionLabel }}</span>
                    <span v-if="row.view.deleted" class="badge badge-guest">Deleted</span>
                  </span>
                  <span class="message-meta-line">
                    created {{ formatUtcTimestamp(row.raw.createdAt) }} ·
                    {{ row.view.roleLabel ?? "Member"
                    }}{{
                      row.view.memberCount === undefined ? "" : ` · ${row.view.memberCount} members`
                    }}
                  </span>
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
              <RouterLink v-if="stack.length > 0" to="/messages">Start over</RouterLink>
            </nav>
          </section>
        </template>
      </template>
    </div>
  </main>
</template>
