<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { fetchThreadDetail, sendThreadReply } from "../api";
import E2eeMessageContent from "../components/E2eeMessageContent.vue";
import MessageNav from "../components/MessageNav.vue";
import SecureMessageForm from "../components/SecureMessageForm.vue";
import {
  DELETED_E2EE_HISTORY_MESSAGE,
  INVALID_PAGE_LINK_MESSAGE,
  isAbortError,
  isInvalidPageLinkError,
  isNotFoundError,
  messageActionErrorMessage,
  UNRECOGNIZED_MESSAGE,
} from "../errors";
import {
  formatUtcTimestamp,
  opaqueContentView,
  protectionLabel,
  resolveMessageContent,
  toConversationMessageRowView,
  toDisplayLabelMap,
  toThreadView,
  type ConversationMessageRowView,
  type MessageContentView,
} from "../format";
import { resolveThreadLabelView } from "../labels";
import { useMessagesLayoutStore } from "../store";
import { nextCursorHref, parseCursorStack, previousCursorHref, topCursor } from "../pagination";
import { buildThreadTree } from "../thread-tree";
import type {
  ThreadDetailData,
  ActionResult,
  Message,
  MessageListItem,
  SecureSubmitPayload,
} from "../types";

interface ReplyRow {
  item: MessageListItem;
  depth: number;
  flattened: boolean;
  orphan: boolean;
  content: MessageContentView;
  view: ConversationMessageRowView;
}

const auth = useAuthStore();
const layout = useMessagesLayoutStore();
const route = useRoute();

const data = shallowRef<ThreadDetailData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const notFound = ref(false);
const invalidLink = ref(false);
let controller: AbortController | null = null;

const id = computed(() => {
  const raw = route.params.id;
  return typeof raw === "string" ? raw : "";
});
const basePath = computed(() => `/messages/threads/${encodeURIComponent(id.value)}`);
const configured = computed(() => layout.configured && data.value?.configured !== false);
const parsedStack = computed(() => parseCursorStack(route.query.cursor));
const stack = computed(() => (parsedStack.value.valid ? parsedStack.value.stack : []));

const thread = computed(() => data.value?.thread ?? null);
const catalog = computed(() => data.value?.catalog);
const labels = computed(() => toDisplayLabelMap(data.value?.labels ?? {}));
const threadView = computed(() => {
  if (!thread.value) return null;
  const labelView = resolveThreadLabelView(thread.value.label, catalog.value);
  return toThreadView(thread.value, labelView?.displayName ?? "Thread");
});
const orderedMessages = computed(() => data.value?.messages ?? []);
const rootItem = computed(() => data.value?.rootItem ?? null);
const rootContent = computed(() =>
  rootItem.value ? resolveMessageContent(rootItem.value.message) : null,
);
const rootRow = computed(() =>
  rootItem.value && rootContent.value
    ? toConversationMessageRowView(rootItem.value, labels.value, {
        content: rootContent.value,
      })
    : null,
);
const rootProtection = computed(
  () => rootContent.value?.protection ?? thread.value?.contentProtection,
);
const effectiveProtection = computed(
  () => thread.value?.contentProtection ?? rootProtection.value ?? "plaintext",
);
const ownWrap = computed(() => data.value?.ownWrap ?? null);
const canPost = computed(() => data.value?.canPost ?? false);
const sourceApp = computed(
  () =>
    rootItem.value?.message.sourceApp ??
    data.value?.sourceApp ??
    orderedMessages.value[0]?.message.sourceApp ??
    "app",
);
const rootIsGroupLessE2ee = computed(
  () => thread.value?.groupId === undefined && rootProtection.value === "e2ee",
);
const groupDeleted = computed(() => data.value?.group?.deletedAt !== undefined);
const deletedE2ee = computed(() => groupDeleted.value && effectiveProtection.value === "e2ee");
const replyDisabledMessage = computed<string | undefined>(() => {
  if (canPost.value) return undefined;
  if (rootIsGroupLessE2ee.value) {
    return "End-to-end encryption is not supported for standalone threads.";
  }
  return "You cannot reply in this thread.";
});

function plainPreview(content: MessageContentView): string {
  if (content.state === "decoded") return content.subject ?? "(no subject)";
  if (content.state === "e2ee") return "Encrypted message";
  return "Message";
}

const replyRows = computed<ReplyRow[]>(() => {
  const currentThread = thread.value;
  if (!currentThread) return [];
  const entries = buildThreadTree(
    orderedMessages.value.map((item) => {
      const id = item.message.id;
      const replyToMessageId = item.message.replyToMessageId;
      return replyToMessageId === undefined ? { id, item } : { id, replyToMessageId, item };
    }),
    { rootMessageId: currentThread.rootMessageId },
  );
  return entries.map((entry) => {
    const content = resolveMessageContent(entry.item.item.message);
    return {
      item: entry.item.item,
      depth: entry.depth,
      flattened: entry.flattened,
      orphan: entry.orphan,
      content,
      view: toConversationMessageRowView(entry.item.item, labels.value, { content }),
    };
  });
});
const previews = computed(() => {
  const map = new Map<string, string>();
  for (const row of replyRows.value) {
    map.set(row.item.message.id, plainPreview(row.content));
  }
  return map;
});
const requestedReplyTo = computed(() =>
  typeof route.query.replyTo === "string" ? route.query.replyTo : undefined,
);
const initialReplyToMessageId = computed<string | undefined>(() => {
  const requested = requestedReplyTo.value;
  if (requested === undefined) return undefined;
  if (requested === rootItem.value?.message.id) return requested;
  return orderedMessages.value.some((item) => item.message.id === requested)
    ? requested
    : undefined;
});
const replyToOptions = computed<Array<{ value: string; label: string }>>(() => {
  const options: Array<{ value: string; label: string }> = [];
  const currentRoot = rootItem.value;
  const currentRootContent = rootContent.value;
  const currentThread = thread.value;
  if (!currentThread) return options;
  const rootLabel = `Root: ${plainPreview(
    currentRootContent ?? opaqueContentView(effectiveProtection.value, "metadata"),
  )}`;
  if (currentRoot) {
    options.push({ value: currentRoot.message.id, label: rootLabel });
  }
  for (const row of replyRows.value.slice(0, 20)) {
    options.push({
      value: row.item.message.id,
      label: `${plainPreview(row.content)} (${formatUtcTimestamp(row.item.message.createdAt)})`,
    });
  }
  const requested = requestedReplyTo.value;
  if (requested !== undefined && !options.some((option) => option.value === requested)) {
    if (requested === currentRoot?.message.id) {
      options.push({ value: requested, label: rootLabel });
    } else {
      const targetItem = orderedMessages.value.find((item) => item.message.id === requested);
      if (targetItem !== undefined) {
        options.push({
          value: requested,
          label: `${previews.value.get(requested) ?? "Message"} (${formatUtcTimestamp(
            targetItem.message.createdAt,
          )})`,
        });
      }
    }
  }
  return options;
});
const nextHref = computed(() => {
  if (data.value?.nextCursor === undefined) return null;
  return nextCursorHref(basePath.value, stack.value, data.value.nextCursor);
});
const previousHref = computed(() => previousCursorHref(basePath.value, stack.value));

function replyHref(messageId: string): string {
  const params = new URLSearchParams();
  for (const cursorValue of stack.value) params.append("cursor", cursorValue);
  params.set("replyTo", messageId);
  return `${basePath.value}?${params.toString()}#reply-form`;
}

function replyParentLabel(replyToMessageId: string | undefined, orphan: boolean): string | null {
  if (replyToMessageId === undefined) return null;
  const currentThread = thread.value;
  if (!currentThread) return null;
  if (replyToMessageId === currentThread.rootMessageId) return "the root message";
  if (orphan) return "an earlier message (not on this page)";
  return previews.value.get(replyToMessageId) ?? "an earlier message";
}

async function load(showLoading = true): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  error.value = null;
  invalidLink.value = false;
  if (!auth.user) {
    data.value = null;
    loading.value = false;
    notFound.value = false;
    return;
  }
  const parsed = parseCursorStack(route.query.cursor);
  if (!parsed.valid) {
    data.value = null;
    loading.value = false;
    invalidLink.value = true;
    return;
  }
  if (showLoading) loading.value = true;
  try {
    const cursor = topCursor(parsed.stack);
    const rootDelivery =
      typeof route.query.rootDelivery === "string" ? route.query.rootDelivery : undefined;
    const box = typeof route.query.box === "string" ? route.query.box : undefined;
    const result = await fetchThreadDetail(
      id.value,
      {
        ...(cursor === undefined ? {} : { cursor }),
        ...(box === undefined ? {} : { box }),
        ...(rootDelivery === undefined ? {} : { rootDelivery }),
      },
      current.signal,
    );
    if (current.signal.aborted) return;
    notFound.value = false;
    data.value = result;
  } catch (caught) {
    if (current.signal.aborted || isAbortError(caught)) return;
    if (isNotFoundError(caught)) {
      notFound.value = true;
      data.value = null;
      return;
    }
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

async function submitReply(payload: SecureSubmitPayload): Promise<ActionResult> {
  const currentThread = thread.value;
  if (!currentThread) {
    return { success: false, error: UNRECOGNIZED_MESSAGE };
  }
  return sendThreadReply(currentThread.id, {
    subject: payload.subject,
    body: payload.body,
    contentProtection: payload.contentProtection,
    idempotencyKey: payload.idempotencyKey,
    ...(payload.contentEnvelope === undefined ? {} : { contentEnvelope: payload.contentEnvelope }),
    ...(payload.replyToMessageId === undefined
      ? {}
      : { replyToMessageId: payload.replyToMessageId }),
  });
}

watch(
  () => [auth.user?.sub ?? null, id.value, route.query.cursor, route.query.rootDelivery],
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
      <h1>{{ notFound ? "Thread not found" : "Thread" }}</h1>
      <template v-if="!auth.user">
        <p>Sign in to view this thread.</p>
        <RouterLink to="/login" class="btn btn-primary">Sign in</RouterLink>
      </template>
      <template v-else-if="notFound">
        <p>This thread is not available.</p>
        <RouterLink to="/messages">Back to conversations</RouterLink>
      </template>
      <p v-else-if="!configured">Messages are not configured for this deployment.</p>
      <p v-else-if="loading" class="message-loading" role="status">Loading thread…</p>
      <template v-else-if="invalidLink">
        <p>{{ INVALID_PAGE_LINK_MESSAGE }}</p>
        <RouterLink :to="basePath">Start over</RouterLink>
      </template>
      <template v-else-if="error">
        <p>{{ error }}</p>
        <RouterLink to="/messages">Back to conversations</RouterLink>
      </template>
      <template v-else-if="data && thread && threadView && auth.user">
        <MessageNav back />
        <p class="message-back">
          <RouterLink v-if="thread.groupId" :to="`/messages/${encodeURIComponent(thread.groupId)}`">
            ← Back to conversation
          </RouterLink>
          <RouterLink v-else to="/messages/inbox">← Back to inbox</RouterLink>
        </p>
        <header class="message-section">
          <h1>{{ threadView.displayName }}</h1>
          <p class="message-meta-line">
            <span class="badge badge-guest">{{ protectionLabel(effectiveProtection) }}</span>
            created {{ threadView.createdAtLabel }} · root
            <code>{{ thread.rootMessageId.slice(0, 8) }}</code>
          </p>
          <p v-if="thread.groupId" class="message-help">
            Group-bound thread: replies inherit the conversation's protection and live membership.
            Flat replies only; no nested threads.
          </p>
          <p v-else class="message-help">
            Standalone thread on a group-less root: explicit managed or plaintext protection
            matching the root; flat replies only.
          </p>
          <p v-if="deletedE2ee" class="message-notice">
            {{ DELETED_E2EE_HISTORY_MESSAGE }}
          </p>
          <p v-if="rootIsGroupLessE2ee" class="message-error">
            End-to-end encryption is not supported for standalone threads.
          </p>
        </header>

        <section class="message-section" aria-labelledby="root-heading">
          <h2 id="root-heading">Root message</h2>
          <article v-if="rootItem && rootContent" class="message-detail-card">
            <p class="message-meta">
              <span class="message-sender">{{ rootRow?.senderLabel }}</span>
              <span class="badge badge-guest">{{ protectionLabel(rootContent.protection) }}</span>
              <span class="message-meta-line">
                {{ formatUtcTimestamp(rootItem.message.createdAt) }}
              </span>
            </p>
            <template
              v-if="
                rootContent.state === 'e2ee' &&
                rootContent.contentEnvelope &&
                thread.groupId !== undefined
              "
            >
              <E2eeMessageContent
                :envelope="rootContent.contentEnvelope"
                :source-app="rootItem.message.sourceApp"
                :group-id="thread.groupId"
                :viewer-auth-sub="auth.user.sub"
                :own-wrap="ownWrap"
                :group-deleted="deletedE2ee"
              />
            </template>
            <template v-else-if="rootContent.state === 'decoded'">
              <h3>{{ rootContent.subject }}</h3>
              <div class="message-body">{{ rootContent.body }}</div>
            </template>
            <p v-else class="message-notice">
              Root message content is unavailable; replies remain readable if present.
            </p>
          </article>
          <p v-else class="message-notice">
            Root message unavailable (it may have been purged). The thread retains its opaque root
            identifier and any surviving replies remain readable using thread protection derivation.
          </p>
        </section>

        <section class="message-section" aria-labelledby="replies-heading">
          <h2 id="replies-heading">Replies</h2>
          <p v-if="replyRows.length === 0" class="message-empty">No replies yet.</p>
          <ul v-else class="message-list">
            <li
              v-for="entry in replyRows"
              :key="entry.item.message.id"
              :class="`message-card thread-reply thread-reply-depth-${entry.depth}`"
              :data-depth="entry.depth"
              :data-flattened="entry.flattened ? 'true' : undefined"
            >
              <article class="message-detail-card">
                <p class="message-meta">
                  <span class="message-sender">{{ entry.view.senderLabel }}</span>
                  <span class="badge badge-guest">{{ entry.view.protectionLabel }}</span>
                  <span class="message-meta-line">{{ entry.view.createdAtLabel }}</span>
                </p>
                <template
                  v-if="
                    entry.content.state === 'e2ee' &&
                    entry.content.contentEnvelope &&
                    entry.item.message.contentProtection === 'e2ee'
                  "
                >
                  <E2eeMessageContent
                    :envelope="entry.content.contentEnvelope"
                    :source-app="entry.item.message.sourceApp"
                    :group-id="entry.item.message.groupId"
                    :root-message-id="thread.rootMessageId"
                    :viewer-auth-sub="auth.user.sub"
                    :own-wrap="ownWrap"
                    :group-deleted="deletedE2ee"
                  />
                </template>
                <template v-else>
                  <h3>{{ entry.view.subject }}</h3>
                  <div class="message-body">{{ entry.view.body }}</div>
                </template>
                <p
                  v-if="replyParentLabel(entry.view.replyToMessageId, entry.orphan) !== null"
                  class="message-meta-line"
                >
                  Replying to {{ replyParentLabel(entry.view.replyToMessageId, entry.orphan) }}
                </p>
                <p v-if="entry.flattened" class="message-meta-line">
                  Deeper reply shown at the display limit.
                </p>
                <p v-if="canPost" class="message-meta-line">
                  <RouterLink :to="replyHref(entry.item.message.id)">Reply</RouterLink>
                </p>
              </article>
            </li>
          </ul>
          <nav
            v-if="nextHref !== null || previousHref !== null"
            class="message-pagination"
            aria-label="Pagination"
          >
            <RouterLink v-if="previousHref !== null" :to="previousHref">Previous</RouterLink>
            <RouterLink v-if="nextHref !== null" :to="nextHref">Next</RouterLink>
          </nav>
        </section>

        <section id="reply-form" class="message-section" aria-labelledby="reply-heading">
          <h2 id="reply-heading">Reply</h2>
          <SecureMessageForm
            :key="initialReplyToMessageId ?? 'thread-reply-form'"
            :submit="submitReply"
            :effective-protection="effectiveProtection"
            :source-app="sourceApp"
            :viewer-auth-sub="auth.user.sub"
            :group-id="thread.groupId"
            :root-message-id="thread.rootMessageId"
            :own-wrap="ownWrap"
            submit-label="Send reply"
            :reply-to-options="replyToOptions"
            :initial-reply-to-message-id="initialReplyToMessageId"
            :disabled-message="replyDisabledMessage"
            @sent="load(false)"
          />
        </section>
      </template>
    </div>
  </main>
</template>
