<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { createThread, fetchOutboxDetail } from "../api";
import E2eeMessageContent from "../components/E2eeMessageContent.vue";
import FanoutRetryButton from "../components/FanoutRetryButton.vue";
import MessageNav from "../components/MessageNav.vue";
import SecureMessageForm from "../components/SecureMessageForm.vue";
import {
  DELETED_E2EE_HISTORY_MESSAGE,
  INVALID_PAGE_LINK_MESSAGE,
  isAbortError,
  isInvalidPageLinkError,
  isNotFoundError,
  messageActionErrorMessage,
} from "../errors";
import {
  protectionLabel,
  resolveMessageContent,
  toDisplayLabelMap,
  toOutboxDetailView,
  toOutboxFanoutProgressView,
} from "../format";
import { resolveThreadLabelView, resolveGroupLabelView } from "../labels";
import { useMessagesLayoutStore } from "../store";
import { parseOpaqueCursor, queryHref } from "../pagination";
import type { ActionResult, OutboxDetailData, SecureSubmitPayload } from "../types";

const auth = useAuthStore();
const layout = useMessagesLayoutStore();
const route = useRoute();

const data = shallowRef<OutboxDetailData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const notFound = ref(false);
const invalidLink = ref(false);
let controller: AbortController | null = null;

const id = computed(() => {
  const raw = route.params.id;
  return typeof raw === "string" ? raw : "";
});
const basePath = computed(() => `/messages/outbox/${encodeURIComponent(id.value)}`);
const deliveriesCursor = computed(() => parseOpaqueCursor(route.query.deliveriesCursor));
const configured = computed(() => layout.configured && data.value?.configured !== false);

const content = computed(() =>
  data.value ? resolveMessageContent(data.value.detail.message) : null,
);
const catalog = computed(() => data.value?.catalog);
const message = computed(() => data.value?.detail.message ?? null);
const detail = computed(() => data.value?.detail ?? null);
const groupDeleted = computed(() => data.value?.groupDeleted === true);
const groupDisplayName = computed(() => {
  const group = detail.value?.group;
  return group ? resolveGroupLabelView(group.label, catalog.value).displayName : undefined;
});
const threadDisplayName = computed(() => {
  const thread = detail.value?.thread;
  if (!thread) return undefined;
  return resolveThreadLabelView(thread.label, catalog.value)?.displayName ?? "Thread";
});
const isSender = computed(
  () =>
    message.value?.senderKind === "user" &&
    message.value.senderAuthSub !== undefined &&
    message.value.senderAuthSub === auth.user?.sub,
);
const view = computed(() => {
  const currentDetail = detail.value;
  if (!currentDetail || content.value === null) return null;
  const labelNames: { group?: string; thread?: string } = {};
  if (groupDisplayName.value !== undefined) labelNames.group = groupDisplayName.value;
  if (threadDisplayName.value !== undefined) labelNames.thread = threadDisplayName.value;
  return toOutboxDetailView(
    currentDetail,
    toDisplayLabelMap(data.value?.labels ?? {}),
    labelNames,
    content.value,
    { senderCanRetry: isSender.value },
  );
});
const fanout = computed(() => {
  const current = detail.value?.fanout;
  return current ? toOutboxFanoutProgressView(current) : undefined;
});
const fanoutActive = computed(
  () => fanout.value !== undefined && !fanout.value.complete && !fanout.value.failed,
);
const ownWrap = computed(() => {
  if (!message.value || message.value.contentProtection !== "e2ee" || !message.value.groupId) {
    return null;
  }
  return data.value?.ownWrap ?? null;
});
const canReplyInThread = computed(
  () =>
    isSender.value &&
    message.value?.threadId === undefined &&
    !groupDeleted.value &&
    detail.value?.fanout?.audienceKind !== "explicit" &&
    !fanoutActive.value,
);
const deliveriesNextHref = computed(() => {
  if (!view.value?.deliveriesHasMore || view.value.nextDeliveriesCursor === undefined) {
    return null;
  }
  return queryHref(basePath.value, [["deliveriesCursor", view.value.nextDeliveriesCursor]]);
});
const threadLabels = computed(() =>
  (catalog.value?.threads ?? []).map((entry) => ({
    label: entry.label,
    displayName: entry.displayName,
  })),
);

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
  const parsed = parseOpaqueCursor(route.query.deliveriesCursor);
  if (!parsed.valid) {
    data.value = null;
    loading.value = false;
    invalidLink.value = true;
    return;
  }
  if (showLoading) loading.value = true;
  try {
    const result = await fetchOutboxDetail(
      id.value,
      parsed.cursor === undefined ? {} : { deliveriesCursor: parsed.cursor },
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

async function submitThread(payload: SecureSubmitPayload): Promise<ActionResult> {
  const currentMessage = message.value;
  if (!currentMessage) {
    return { success: false, error: "This message is not available." };
  }
  return createThread({
    rootMessageId: currentMessage.id,
    surface: "outbox",
    reference: currentMessage.id,
    subject: payload.subject,
    body: payload.body,
    contentProtection: payload.contentProtection,
    idempotencyKey: payload.idempotencyKey,
    ...(payload.contentEnvelope === undefined ? {} : { contentEnvelope: payload.contentEnvelope }),
    ...(payload.label === undefined ? {} : { label: payload.label }),
    ...(payload.replyToMessageId === undefined
      ? {}
      : { replyToMessageId: payload.replyToMessageId }),
  });
}

watch(
  () => [auth.user?.sub ?? null, id.value, route.query.deliveriesCursor],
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
      <h1>{{ notFound ? "Message not found" : "Sent message" }}</h1>
      <template v-if="!auth.user">
        <p>Sign in to view your messages.</p>
        <RouterLink to="/login" class="btn btn-primary">Sign in</RouterLink>
      </template>
      <template v-else-if="notFound">
        <p>This message is not available.</p>
        <RouterLink to="/messages/outbox">Back to outbox</RouterLink>
      </template>
      <p v-else-if="!configured">Messages are not configured for this deployment.</p>
      <p v-else-if="loading" class="message-loading" role="status">Loading message…</p>
      <template v-else-if="invalidLink">
        <MessageNav back />
        <p>{{ INVALID_PAGE_LINK_MESSAGE }}</p>
        <RouterLink :to="basePath">Start over</RouterLink>
      </template>
      <template v-else-if="error">
        <p>Messages are unavailable right now.</p>
        <RouterLink :to="basePath">Reload</RouterLink>
      </template>
      <template v-else-if="data && view && message && content">
        <MessageNav back />
        <p class="message-back">
          <RouterLink to="/messages/outbox">← Back to outbox</RouterLink>
        </p>
        <article class="message-detail">
          <h1>{{ view.subject }}</h1>
          <p class="message-meta-line">
            <span class="badge badge-guest">{{ protectionLabel(content.protection) }}</span>
          </p>
          <dl class="message-meta-list">
            <dt>Kind</dt>
            <dd>{{ view.kind }}</dd>
            <dt>Sent</dt>
            <dd>{{ view.createdAtLabel }}</dd>
            <dt>Recipient limit</dt>
            <dd>{{ view.recipientLimit }}</dd>
            <template v-if="view.group">
              <dt>Group</dt>
              <dd>
                <RouterLink :to="`/messages/${encodeURIComponent(view.group.id)}`">
                  {{ view.group.displayName }}
                </RouterLink>
                <div class="message-meta-line">
                  {{ view.group.protectionLabel }} · {{ view.group.postPolicyLabel }} ·
                  {{ view.group.memberVisibilityLabel }}
                </div>
              </dd>
            </template>
            <template v-if="view.thread">
              <dt>Thread</dt>
              <dd>
                <RouterLink :to="`/messages/threads/${encodeURIComponent(view.thread.id)}`">
                  {{ view.thread.displayName }}
                </RouterLink>
              </dd>
            </template>
          </dl>
          <template v-if="content.state === 'e2ee' && content.contentEnvelope && message.groupId">
            <p v-if="groupDeleted" class="message-notice">{{ DELETED_E2EE_HISTORY_MESSAGE }}</p>
            <E2eeMessageContent
              v-else-if="ownWrap"
              :envelope="content.contentEnvelope"
              :source-app="message.sourceApp"
              :group-id="message.groupId"
              :viewer-auth-sub="auth.user.sub"
              :own-wrap="ownWrap"
              :group-deleted="groupDeleted"
            />
            <p v-else class="message-notice">
              Encrypted message — open with an encryption key setup to decrypt.
            </p>
          </template>
          <template v-else>
            <div class="message-body">{{ view.body }}</div>
            <p v-if="view.actionUrl">
              <a :href="view.actionUrl" rel="noopener noreferrer" target="_blank">Open link</a>
            </p>
            <pre v-if="view.dataJson" class="message-data">{{ view.dataJson }}</pre>
          </template>
        </article>

        <section v-if="fanout" class="message-section" aria-labelledby="fanout-heading">
          <h2 id="fanout-heading">Fan-out</h2>
          <p class="message-help" role="status">
            {{ fanout.stateLabel }} · {{ fanout.audienceKindLabel }} ·
            {{ fanout.deliveredCount }} of {{ fanout.targetCount }} deliveries ·
            {{ fanout.attempts }} attempt(s)
          </p>
          <dl class="message-meta-list">
            <dt>State</dt>
            <dd>{{ fanout.stateLabel }}</dd>
            <dt>Audience</dt>
            <dd>{{ fanout.audienceKindLabel }}</dd>
            <template v-if="fanout.membershipVersion !== undefined">
              <dt>Membership version</dt>
              <dd>{{ fanout.membershipVersion }}</dd>
            </template>
            <dt>Target count</dt>
            <dd>{{ fanout.targetCount }}</dd>
            <dt>Delivered count</dt>
            <dd>{{ fanout.deliveredCount }}</dd>
            <dt>Recipient limit</dt>
            <dd>{{ fanout.recipientLimit }}</dd>
            <dt>Attempts</dt>
            <dd>{{ fanout.attempts }}</dd>
            <template v-if="fanout.lastError">
              <dt>Last error</dt>
              <dd>{{ fanout.lastError }}</dd>
            </template>
            <template v-if="fanout.failedAtLabel">
              <dt>Failed at</dt>
              <dd>{{ fanout.failedAtLabel }}</dd>
            </template>
          </dl>
          <p class="message-pagination">
            <RouterLink :to="basePath">Refresh progress</RouterLink>
          </p>
          <FanoutRetryButton
            v-if="view.senderCanRetry"
            :message-id="view.messageId"
            label="Retry failed fan-out"
            @retried="load(false)"
          />
          <p v-else-if="fanout.failed" class="message-notice">
            Only the original sender can retry this failed fan-out.
          </p>
        </section>

        <section
          v-if="canReplyInThread"
          class="message-section"
          aria-labelledby="reply-thread-heading"
        >
          <h2 id="reply-thread-heading">Reply in thread</h2>
          <SecureMessageForm
            :submit="submitThread"
            :effective-protection="message.contentProtection"
            :source-app="message.sourceApp"
            :viewer-auth-sub="auth.user.sub"
            :group-id="message.groupId"
            :root-message-id="message.id"
            :own-wrap="ownWrap"
            submit-label="Post first thread reply"
            show-thread-label
            :thread-labels="threadLabels"
          />
        </section>

        <section class="message-section" aria-labelledby="deliveries-heading">
          <h2 id="deliveries-heading">Deliveries</h2>
          <p v-if="view.deliverySummary" class="message-meta-line">
            Total {{ view.deliverySummary.total }} · Unread {{ view.deliverySummary.unread ?? 0 }} ·
            Read {{ view.deliverySummary.read ?? 0 }} · Archived
            {{ view.deliverySummary.archived ?? 0 }} · Deleted
            {{ view.deliverySummary.deleted ?? 0 }}
          </p>
          <template v-if="view.deliveries.length === 0">
            <p v-if="fanoutActive" class="message-notice">
              Fan-out is still in progress; deliveries will appear as they are created.
            </p>
            <p v-else>No deliveries.</p>
          </template>
          <ul v-else class="message-detail-list">
            <li
              v-for="(deliveryRow, index) in view.deliveries"
              :key="index"
              class="message-detail-card"
            >
              <dl class="message-meta-list">
                <dt>Recipient</dt>
                <dd>
                  <span class="message-sender">{{ deliveryRow.recipientLabel }}</span>
                  <template v-if="deliveryRow.recipientAdmin">
                    {{ " " }}<span class="badge badge-admin">Admin</span>
                  </template>
                </dd>
                <dt>State</dt>
                <dd>{{ deliveryRow.stateLabel }}</dd>
                <template v-if="deliveryRow.readAtLabel">
                  <dt>Read at</dt>
                  <dd>{{ deliveryRow.readAtLabel }}</dd>
                </template>
                <template v-if="deliveryRow.archivedAtLabel">
                  <dt>Archived at</dt>
                  <dd>{{ deliveryRow.archivedAtLabel }}</dd>
                </template>
                <template v-if="deliveryRow.deletedAtLabel">
                  <dt>Deleted at</dt>
                  <dd>{{ deliveryRow.deletedAtLabel }}</dd>
                </template>
                <dt>Created</dt>
                <dd>{{ deliveryRow.createdAtLabel }}</dd>
              </dl>
            </li>
          </ul>
          <nav
            v-if="deliveriesNextHref !== null"
            class="message-pagination"
            aria-label="Delivery pagination"
          >
            <RouterLink :to="deliveriesNextHref">More deliveries</RouterLink>
          </nav>
        </section>

        <p
          v-if="deliveriesCursor.valid && deliveriesCursor.cursor !== undefined"
          class="message-pagination"
        >
          <RouterLink :to="basePath">Start over</RouterLink>
        </p>
      </template>
    </div>
  </main>
</template>
