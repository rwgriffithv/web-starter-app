<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { createThread, fetchInboxDetail } from "../api";
import E2eeMessageContent from "../components/E2eeMessageContent.vue";
import InboxActions from "../components/InboxActions.vue";
import MessageNav from "../components/MessageNav.vue";
import SecureMessageForm from "../components/SecureMessageForm.vue";
import {
  DELETED_E2EE_HISTORY_MESSAGE,
  isAbortError,
  isNotFoundError,
  messageActionErrorMessage,
} from "../errors";
import {
  protectionLabel,
  resolveMessageContent,
  toDisplayLabelMap,
  toInboxDetailView,
} from "../format";
import {
  canPostInGroup,
  isReservedGroupLabel,
  resolveGroupDisplayName,
  resolveThreadLabelView,
} from "../labels";
import { useMessagesLayoutStore } from "../store";
import type {
  InboxDetailData,
  ActionResult,
  DeliveryState,
  MessageContentProtection,
  SecureSubmitPayload,
} from "../types";

const auth = useAuthStore();
const layout = useMessagesLayoutStore();
const route = useRoute();

const data = shallowRef<InboxDetailData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const notFound = ref(false);
let controller: AbortController | null = null;

const id = computed(() => {
  const raw = route.params.id;
  return typeof raw === "string" ? raw : "";
});
const configured = computed(() => layout.configured && data.value?.configured !== false);
const reloadPath = computed(() => `/messages/inbox/${encodeURIComponent(id.value)}`);

const content = computed(() =>
  data.value ? resolveMessageContent(data.value.detail.message) : null,
);
const view = computed(() => {
  if (!data.value || content.value === null) return null;
  return toInboxDetailView(data.value.detail, toDisplayLabelMap(data.value.labels), content.value);
});

const message = computed(() => data.value?.detail.message ?? null);
const group = computed(() => data.value?.group ?? null);
const thread = computed(() => data.value?.thread ?? null);
const catalog = computed(() => data.value?.catalog);
const ownWrap = computed(() => data.value?.ownWrap ?? null);

const groupDisplayName = computed(() =>
  group.value ? resolveGroupDisplayName(group.value, catalog.value) : undefined,
);
const threadDisplayName = computed(() => {
  if (!thread.value) return undefined;
  return resolveThreadLabelView(thread.value.label, catalog.value)?.displayName ?? "Thread";
});
const effectiveProtection = computed<MessageContentProtection>(
  () => group.value?.contentProtection ?? content.value?.protection ?? "plaintext",
);
const groupDeleted = computed(() => group.value?.deletedAt !== undefined);
const deletedE2ee = computed(() => groupDeleted.value && effectiveProtection.value === "e2ee");
const oneMemberDirect = computed(
  () =>
    group.value !== null &&
    isReservedGroupLabel(group.value.label) &&
    (group.value.memberCount ?? 0) <= 1,
);
const canPost = computed(() => {
  const currentMessage = message.value;
  if (!currentMessage) return false;
  if (currentMessage.groupId) {
    const currentGroup = group.value;
    if (!currentGroup) return false;
    return (
      !groupDeleted.value &&
      currentGroup.role !== null &&
      canPostInGroup({
        role: auth.user?.role === "admin" ? "admin" : "user",
        membershipRole: currentGroup.role,
        postPolicy: currentGroup.postPolicy,
        isActiveMember: currentGroup.role !== null,
      })
    );
  }
  return effectiveProtection.value !== "e2ee";
});
const canStartThread = computed(() => {
  const currentMessage = message.value;
  if (!currentMessage || loading.value) return false;
  const e2ee = effectiveProtection.value === "e2ee";
  return (
    currentMessage.threadId === undefined &&
    canPost.value &&
    !groupDeleted.value &&
    !oneMemberDirect.value &&
    (!e2ee ||
      (currentMessage.groupId !== undefined &&
        data.value?.coverageComplete === true &&
        ownWrap.value !== null &&
        group.value?.role !== null &&
        group.value?.role !== undefined))
  );
});
const isArchived = computed(() => view.value?.state === "archived");
const threadExistsNotice = computed(() => route.query.threadExists === "1");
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
  if (!auth.user) {
    data.value = null;
    loading.value = false;
    notFound.value = false;
    return;
  }
  if (showLoading) loading.value = true;
  try {
    const result = await fetchInboxDetail(id.value, current.signal);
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
    error.value = messageActionErrorMessage(caught);
    data.value = null;
  } finally {
    if (controller === current) {
      loading.value = false;
      controller = null;
    }
  }
}

function onStateChanged(next: DeliveryState): void {
  const current = data.value;
  if (!current) return;
  data.value = {
    ...current,
    detail: {
      ...current.detail,
      delivery: { ...current.detail.delivery, state: next },
    },
  };
}

async function submitThread(payload: SecureSubmitPayload): Promise<ActionResult> {
  const current = data.value;
  if (!current) {
    return { success: false, error: "This message is not available." };
  }
  return createThread({
    rootMessageId: current.detail.message.id,
    surface: "inbox",
    reference: current.detail.delivery.id,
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
  () => [auth.user?.sub ?? null, id.value],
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
      <h1>{{ notFound ? "Message not found" : "Message" }}</h1>
      <template v-if="!auth.user">
        <p>Sign in to view your messages.</p>
        <RouterLink to="/login" class="btn btn-primary">Sign in</RouterLink>
      </template>
      <template v-else-if="notFound">
        <p>This message is not available.</p>
        <RouterLink to="/messages/inbox">Back to inbox</RouterLink>
      </template>
      <p v-else-if="!configured">Messages are not configured for this deployment.</p>
      <p v-else-if="loading" class="message-loading" role="status">Loading message…</p>
      <template v-else-if="error">
        <p>Messages are unavailable right now.</p>
        <RouterLink :to="reloadPath">Reload</RouterLink>
      </template>
      <template v-else-if="data && view && message && content">
        <MessageNav back />
        <p class="message-back">
          <RouterLink :to="isArchived ? '/messages/inbox?state=archived' : '/messages/inbox'">
            ← Back to {{ isArchived ? "archived" : "inbox" }}
          </RouterLink>
        </p>
        <p v-if="threadExistsNotice" class="message-notice">This message already has a thread.</p>
        <p v-if="deletedE2ee" class="message-notice">{{ DELETED_E2EE_HISTORY_MESSAGE }}</p>
        <article class="message-detail">
          <h1>{{ view.subject }}</h1>
          <p class="message-meta-line">
            <span class="badge badge-guest">{{ protectionLabel(content.protection) }}</span>
          </p>
          <dl class="message-meta-list">
            <dt>From</dt>
            <dd>
              <span class="message-sender">{{ view.senderLabel }}</span>
              <template v-if="view.senderAdmin">
                {{ " " }}<span class="badge badge-admin">Admin</span>
              </template>
            </dd>
            <dt>To</dt>
            <dd>{{ view.recipientLabel }}</dd>
            <dt>Kind</dt>
            <dd>{{ view.kind }}</dd>
            <dt>State</dt>
            <dd>{{ view.stateLabel }}</dd>
            <dt>Sent</dt>
            <dd>{{ view.createdAtLabel }}</dd>
            <template v-if="view.groupId">
              <dt>Group</dt>
              <dd>
                <RouterLink
                  v-if="groupDisplayName"
                  :to="`/messages/${encodeURIComponent(view.groupId)}`"
                >
                  {{ groupDisplayName }}
                </RouterLink>
                <template v-else>Group message</template>
              </dd>
            </template>
            <template v-if="view.threadId">
              <dt>Thread</dt>
              <dd>
                <RouterLink :to="`/messages/threads/${encodeURIComponent(view.threadId)}`">
                  {{ threadDisplayName ?? "Thread" }}
                </RouterLink>
              </dd>
            </template>
            <template v-if="view.replyToMessageId">
              <dt>Reply to</dt>
              <dd>An earlier message</dd>
            </template>
          </dl>
          <template v-if="content.state === 'e2ee' && content.contentEnvelope">
            <E2eeMessageContent
              v-if="message.groupId"
              :envelope="content.contentEnvelope"
              :source-app="message.sourceApp"
              :group-id="message.groupId"
              :root-message-id="thread?.rootMessageId"
              :viewer-auth-sub="auth.user.sub"
              :own-wrap="ownWrap"
              :group-deleted="groupDeleted"
            />
            <p v-else class="message-notice">
              Encrypted message — standalone end-to-end encrypted messages are not supported.
            </p>
          </template>
          <template v-else>
            <div class="message-body">{{ view.body }}</div>
            <p v-if="view.actionUrl">
              <a :href="view.actionUrl" rel="noopener noreferrer" target="_blank">Open link</a>
            </p>
            <pre v-if="view.dataJson" class="message-data">{{ view.dataJson }}</pre>
          </template>
          <InboxActions :id="view.deliveryId" :state="view.state" @changed="onStateChanged" />
        </article>
        <section
          v-if="canStartThread"
          class="message-section"
          aria-labelledby="start-thread-heading"
        >
          <h2 id="start-thread-heading">Reply in thread</h2>
          <SecureMessageForm
            :submit="submitThread"
            :effective-protection="effectiveProtection"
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
      </template>
    </div>
  </main>
</template>
