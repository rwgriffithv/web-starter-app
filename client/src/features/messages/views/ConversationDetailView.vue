<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { useAuthStore } from "@/features/auth/store";
import {
  addConversationMembers,
  createThread,
  deleteConversation,
  fetchConversationDetail,
  removeConversationMembers,
  sendConversationMessage,
  setConversationMemberRole,
  updateConversation,
} from "../api";
import E2eeGroupSetup from "../components/E2eeGroupSetup.vue";
import E2eeMessageContent from "../components/E2eeMessageContent.vue";
import MessageNav from "../components/MessageNav.vue";
import SecureMessageForm from "../components/SecureMessageForm.vue";
import {
  DELETED_E2EE_CONFIRM_MESSAGE,
  DELETED_E2EE_HISTORY_MESSAGE,
  displayError,
  INVALID_PAGE_LINK_MESSAGE,
  isAbortError,
  isInvalidPageLinkError,
  isNotFoundError,
  messageActionErrorMessage,
  UNRECOGNIZED_MESSAGE,
} from "../errors";
import {
  resolveMessageContent,
  toConversationMessageRowView,
  toDisplayLabelMap,
  toGroupMemberRowView,
  toGroupView,
  type ConversationMessageRowView,
  type MessageContentView,
} from "../format";
import {
  canPostInGroup,
  canViewGroupMembers,
  isReservedGroupLabel,
  resolveGroupDisplayName,
  resolveThreadLabelView,
} from "../labels";
import { useMessagesLayoutStore } from "../store";
import { nextCursorHref, parseCursorStack, previousCursorHref, topCursor } from "../pagination";
import type {
  ConversationDetailData,
  ActionResult,
  GroupMember,
  GroupRole,
  MessageListItem,
  SecureSubmitPayload,
} from "../types";

const auth = useAuthStore();
const layout = useMessagesLayoutStore();
const route = useRoute();
const router = useRouter();

const data = shallowRef<ConversationDetailData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const notFound = ref(false);
const invalidLink = ref(false);
let controller: AbortController | null = null;

const id = computed(() => {
  const raw = route.params.id;
  return typeof raw === "string" ? raw : "";
});
const basePath = computed(() => `/messages/${encodeURIComponent(id.value)}`);
const configured = computed(() => layout.configured && data.value?.configured !== false);
const parsedStack = computed(() => parseCursorStack(route.query.cursor));
const stack = computed(() => (parsedStack.value.valid ? parsedStack.value.stack : []));
const userRole = computed<"admin" | "user">(() => (auth.user?.role === "admin" ? "admin" : "user"));
const autoStartSetup = computed(() => route.query.setup === "1");

const group = computed(() => data.value?.group ?? null);
const catalog = computed(() => data.value?.catalog);
const labels = computed(() => toDisplayLabelMap(data.value?.labels ?? {}));
const members = computed<GroupMember[]>(() => data.value?.members ?? []);
const membershipRole = computed<GroupRole | null>(() => data.value?.membershipRole ?? null);
const mode = computed(() => data.value?.mode ?? "none");
const view = computed(() =>
  group.value
    ? toGroupView(group.value, resolveGroupDisplayName(group.value, catalog.value))
    : null,
);
const deleted = computed(() => group.value?.deletedAt !== undefined);
const e2ee = computed(() => group.value?.contentProtection === "e2ee");
const ownWrap = computed(() =>
  e2ee.value && membershipRole.value !== null ? (data.value?.ownWrap ?? null) : null,
);
const coverageComplete = computed(() =>
  e2ee.value ? data.value?.coverageComplete === true : true,
);
const sourceApp = computed(() => data.value?.sourceApp ?? "app");
const canPost = computed(() => {
  const currentGroup = group.value;
  const role = membershipRole.value;
  if (!currentGroup || role === null) return false;
  return (
    !deleted.value &&
    canPostInGroup({
      role: userRole.value,
      membershipRole: role,
      postPolicy: currentGroup.postPolicy,
      isActiveMember: role !== null,
    })
  );
});
const oneMemberDirect = computed(() => {
  const currentGroup = group.value;
  return (
    currentGroup !== null &&
    isReservedGroupLabel(currentGroup.label) &&
    (currentGroup.memberCount ?? members.value.length) <= 1
  );
});
const sendDisabled = computed<string | undefined>(() => {
  if (!group.value) return undefined;
  if (mode.value === "admin_read_only") {
    return "Admin read-only view: you are not a member of this conversation.";
  }
  if (deleted.value) return "This conversation has been deleted and is read-only.";
  if (membershipRole.value === null) return "Only conversation members can send messages.";
  if (!canPost.value) return "Only conversation owners can post in this conversation.";
  if (oneMemberDirect.value) return "This direct conversation has no recipients.";
  if (e2ee.value && ownWrap.value === null) {
    return "Your conversation key is missing on this account; repair or restore encryption first.";
  }
  if (e2ee.value && !coverageComplete.value) {
    return "Finish encryption setup before sending messages.";
  }
  return undefined;
});
const canReplyInThread = computed(
  () => canPost.value && !oneMemberDirect.value && sendDisabled.value === undefined,
);
const showMembers = computed(() => {
  const currentGroup = group.value;
  if (!currentGroup || mode.value === "none") return false;
  return canViewGroupMembers({
    role: userRole.value,
    membershipRole: membershipRole.value,
    memberVisibility: currentGroup.memberVisibility,
  });
});
const memberRows = computed(() =>
  members.value.map((member) => ({
    member,
    row: toGroupMemberRowView(member, labels.value),
  })),
);
const decodedItems = computed<
  Array<{
    item: MessageListItem;
    view: ConversationMessageRowView;
    content: MessageContentView;
  }>
>(() => {
  const current = data.value;
  if (!current) return [];
  const rows: Array<{
    item: MessageListItem;
    view: ConversationMessageRowView;
    content: MessageContentView;
  }> = [];
  for (const item of current.messages) {
    const message = item.message;
    if (message.threadId !== undefined) continue;
    const content = resolveMessageContent(message);
    const threadDisplayName =
      item.thread?.label === undefined
        ? undefined
        : resolveThreadLabelView(item.thread.label, current.catalog)?.displayName;
    const rowView = toConversationMessageRowView(item, labels.value, {
      ...(threadDisplayName === undefined ? {} : { threadDisplayName }),
      content,
    });
    rows.push({ item, view: rowView, content });
  }
  return rows;
});
const nextHref = computed(() => {
  if (data.value?.nextCursor === undefined) return null;
  return nextCursorHref(basePath.value, stack.value, data.value.nextCursor);
});
const previousHref = computed(() => previousCursorHref(basePath.value, stack.value));
const threadLabels = computed(() =>
  (catalog.value?.threads ?? []).map((entry) => ({
    label: entry.label,
    displayName: entry.displayName,
  })),
);
const memberLimitMax = computed(() =>
  Math.min(1_000_000, Math.max(group.value?.memberLimit ?? 20, 20)),
);

interface FormAction {
  pending: boolean;
  state: ActionState | null;
  successText: string;
}

function createFormAction(): FormAction {
  return { pending: false, state: null, successText: "" };
}

const renameForm = reactive<FormAction>(createFormAction());
const renameName = ref("");
watch(
  () => group.value?.displayName,
  (next) => {
    if (next !== undefined) renameName.value = next;
  },
  { immediate: true },
);

const policyForm = reactive<FormAction>(createFormAction());
const postPolicy = ref<"members" | "owners">("members");
const memberLimit = ref("20");
watch(
  () => group.value,
  (next) => {
    if (!next) return;
    postPolicy.value = next.postPolicy;
    memberLimit.value = String(next.memberLimit);
  },
  { immediate: true },
);

const addForm = reactive<FormAction>(createFormAction());
const addUsernames = ref("");
const removeForm = reactive<FormAction>(createFormAction());
const removeUsernames = ref("");
const roleForm = reactive<FormAction>(createFormAction());
const roleUsername = ref("");
const roleValue = ref<GroupRole>("owner");
const deleteAction = reactive<FormAction>(createFormAction());

function formFailure(caught: unknown, fallback: string): string {
  return displayError(caught, fallback);
}

function beginAction(form: FormAction): void {
  form.pending = true;
  form.state = null;
  form.successText = "";
}

function failAction(form: FormAction, error: string): void {
  form.state = { success: false, error };
}

function succeedAction(form: FormAction, message: string): void {
  form.successText = message;
  form.state = { success: true };
}

function threadHref(threadId: string | undefined): string {
  return `/messages/threads/${encodeURIComponent(threadId ?? "")}`;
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
    const result = await fetchConversationDetail(
      id.value,
      cursor === undefined ? {} : { cursor },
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

async function submitSend(payload: SecureSubmitPayload): Promise<ActionResult> {
  const currentGroup = group.value;
  if (!currentGroup) {
    return { success: false, error: "This conversation is not available." };
  }
  return sendConversationMessage(currentGroup.id, {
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

function submitThread(rootMessageId: string) {
  return async (payload: SecureSubmitPayload): Promise<ActionResult> => {
    const currentGroup = group.value;
    if (!currentGroup) {
      return { success: false, error: "This conversation is not available." };
    }
    return createThread({
      rootMessageId,
      surface: "conversation",
      reference: currentGroup.id,
      subject: payload.subject,
      body: payload.body,
      contentProtection: payload.contentProtection,
      idempotencyKey: payload.idempotencyKey,
      ...(payload.contentEnvelope === undefined
        ? {}
        : { contentEnvelope: payload.contentEnvelope }),
      ...(payload.label === undefined ? {} : { label: payload.label }),
      ...(payload.replyToMessageId === undefined
        ? {}
        : { replyToMessageId: payload.replyToMessageId }),
    });
  };
}

async function saveName(): Promise<void> {
  if (renameForm.pending || !group.value) return;
  beginAction(renameForm);
  try {
    const result = await updateConversation(group.value.id, { displayName: renameName.value });
    if (!result.success) {
      failAction(renameForm, result.error ?? UNRECOGNIZED_MESSAGE);
      return;
    }
    succeedAction(renameForm, result.message ?? "Conversation settings updated.");
    await load(false);
  } catch (caught) {
    failAction(renameForm, formFailure(caught, "Conversation settings could not be updated."));
  } finally {
    renameForm.pending = false;
  }
}

async function savePolicy(): Promise<void> {
  if (policyForm.pending || !group.value) return;
  beginAction(policyForm);
  try {
    const trimmed = memberLimit.value.trim();
    if (!/^\d+$/.test(trimmed)) {
      failAction(policyForm, "Member limit must be an integer.");
      return;
    }
    const result = await updateConversation(group.value.id, {
      postPolicy: postPolicy.value,
      memberLimit: Number(trimmed),
    });
    if (!result.success) {
      failAction(policyForm, result.error ?? UNRECOGNIZED_MESSAGE);
      return;
    }
    succeedAction(policyForm, result.message ?? "Conversation settings updated.");
    await load(false);
  } catch (caught) {
    failAction(policyForm, formFailure(caught, "Conversation settings could not be updated."));
  } finally {
    policyForm.pending = false;
  }
}

async function addMembers(): Promise<void> {
  if (addForm.pending || !group.value) return;
  beginAction(addForm);
  try {
    const result = await addConversationMembers(group.value.id, addUsernames.value);
    if (!result.success) {
      failAction(addForm, result.error ?? UNRECOGNIZED_MESSAGE);
      return;
    }
    succeedAction(addForm, result.message ?? "Members added.");
    addUsernames.value = "";
    await load(false);
  } catch (caught) {
    failAction(addForm, formFailure(caught, "Members could not be added."));
  } finally {
    addForm.pending = false;
  }
}

async function removeMembers(): Promise<void> {
  if (removeForm.pending || !group.value) return;
  beginAction(removeForm);
  try {
    const result = await removeConversationMembers(group.value.id, removeUsernames.value);
    if (!result.success) {
      failAction(removeForm, result.error ?? UNRECOGNIZED_MESSAGE);
      return;
    }
    succeedAction(removeForm, result.message ?? "Members removed.");
    removeUsernames.value = "";
    await load(false);
  } catch (caught) {
    failAction(removeForm, formFailure(caught, "Members could not be removed."));
  } finally {
    removeForm.pending = false;
  }
}

async function updateRole(): Promise<void> {
  if (roleForm.pending || !group.value) return;
  beginAction(roleForm);
  try {
    const trimmed = roleUsername.value.trim();
    if (trimmed === "") {
      failAction(roleForm, "Conversation, username, and role are required.");
      return;
    }
    const result = await setConversationMemberRole(group.value.id, trimmed, roleValue.value);
    if (!result.success) {
      failAction(roleForm, result.error ?? UNRECOGNIZED_MESSAGE);
      return;
    }
    succeedAction(roleForm, result.message ?? "Member role updated.");
    roleUsername.value = "";
    await load(false);
  } catch (caught) {
    failAction(roleForm, formFailure(caught, "Member role could not be updated."));
  } finally {
    roleForm.pending = false;
  }
}

async function removeConversation(): Promise<void> {
  if (deleteAction.pending || !group.value) return;
  const confirmation = e2ee.value
    ? DELETED_E2EE_CONFIRM_MESSAGE
    : "Delete this conversation? Members may retain readable history, but writes are disabled.";
  if (!window.confirm(confirmation)) {
    return;
  }
  beginAction(deleteAction);
  try {
    const result = await deleteConversation(group.value.id);
    if (!result.success) {
      failAction(deleteAction, result.error ?? UNRECOGNIZED_MESSAGE);
      return;
    }
    await router.push(result.redirectTo ?? "/messages");
  } catch (caught) {
    failAction(deleteAction, formFailure(caught, "Conversation could not be deleted."));
  } finally {
    deleteAction.pending = false;
  }
}

watch(
  () => [auth.user?.sub ?? null, id.value, route.query.cursor],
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
      <h1 v-if="!(data && group && view && auth.user)">
        {{ notFound ? "Conversation not found" : "Conversation" }}
      </h1>
      <template v-if="!auth.user">
        <p>Sign in to view this conversation.</p>
        <RouterLink to="/login" class="btn btn-primary">Sign in</RouterLink>
      </template>
      <template v-else-if="notFound">
        <p>This conversation is not available.</p>
        <RouterLink to="/messages">Back to conversations</RouterLink>
      </template>
      <p v-else-if="!configured">Messages are not configured for this deployment.</p>
      <p v-else-if="loading" class="message-loading" role="status">Loading conversation…</p>
      <template v-else-if="invalidLink">
        <p>{{ INVALID_PAGE_LINK_MESSAGE }}</p>
        <RouterLink :to="basePath">Start over</RouterLink>
      </template>
      <template v-else-if="error">
        <p>{{ error }}</p>
        <RouterLink to="/messages">Back to conversations</RouterLink>
      </template>
      <template v-else-if="data && group && view && auth.user">
        <MessageNav back />
        <p class="message-back">
          <RouterLink to="/messages">← Back to conversations</RouterLink>
        </p>
        <header class="message-section">
          <h1>{{ view.displayName }}</h1>
          <p class="message-meta-line">
            <span class="badge badge-guest">{{ view.protectionLabel }}</span>
            <template v-if="view.deleted">
              {{ " " }}<span class="badge badge-guest">Deleted</span>
            </template>
            <template v-if="view.roleLabel"> {{ " " }}<span>{{ view.roleLabel }}</span> </template>
            <template v-else> {{ " " }}<span>Admin read-only</span> </template>
            · {{ view.postPolicyLabel }} · {{ view.memberVisibilityLabel }} · created
            {{ view.createdAtLabel }}
          </p>
          <p v-if="mode === 'admin_read_only'" class="message-notice">
            Admin read-only view: you can read this conversation and its posts, including managed
            and plaintext content. End-to-end encrypted messages remain opaque ciphertext without a
            member wrap. You cannot post, manage members, or change settings.
          </p>
          <p v-if="deleted" class="message-notice">
            {{
              e2ee
                ? DELETED_E2EE_HISTORY_MESSAGE
                : "This conversation has been deleted; writes are disabled."
            }}
          </p>
          <p v-if="e2ee" class="message-notice">
            End-to-end encrypted conversation: membership is fixed, messages are decrypted only in a
            member browser with an encryption identity and key wrap.
          </p>
        </header>

        <E2eeGroupSetup
          v-if="e2ee && mode !== 'admin_read_only' && !deleted"
          :group-id="group.id"
          :viewer-auth-sub="auth.user.sub"
          :is-owner="membershipRole === 'owner'"
          :coverage-complete="coverageComplete"
          :own-wrap="ownWrap"
          :auto-start="autoStartSetup"
          @updated="load(false)"
        />

        <section class="message-section" aria-labelledby="timeline-heading">
          <h2 id="timeline-heading">Messages</h2>
          <p v-if="decodedItems.length === 0" class="message-empty">No messages yet.</p>
          <ul v-else class="message-list">
            <li v-for="entry in decodedItems" :key="entry.item.message.id" class="message-card">
              <article class="message-detail-card">
                <p class="message-meta">
                  <span class="message-sender">{{ entry.view.senderLabel }}</span>
                  <span class="badge badge-guest">{{ entry.view.protectionLabel }}</span>
                  <span class="message-meta-line">{{ entry.view.createdAtLabel }}</span>
                </p>
                <template
                  v-if="
                    entry.view.contentState === 'e2ee' &&
                    entry.content.contentEnvelope &&
                    entry.item.message.contentProtection === 'e2ee'
                  "
                >
                  <p v-if="mode === 'admin_read_only'" class="message-notice">
                    End-to-end encrypted message — ciphertext only for non-member admins.
                  </p>
                  <E2eeMessageContent
                    v-else
                    :envelope="entry.content.contentEnvelope"
                    :source-app="entry.item.message.sourceApp"
                    :group-id="entry.item.message.groupId"
                    :viewer-auth-sub="auth.user.sub"
                    :own-wrap="ownWrap"
                    :group-deleted="deleted"
                  />
                </template>
                <template v-else>
                  <h3>{{ entry.view.subject }}</h3>
                  <div class="message-body">{{ entry.view.body }}</div>
                  <p v-if="entry.view.actionUrl">
                    <a :href="entry.view.actionUrl" rel="noopener noreferrer" target="_blank">
                      Open link
                    </a>
                  </p>
                  <pre v-if="entry.view.dataJson" class="message-data">{{
                    entry.view.dataJson
                  }}</pre>
                </template>
                <template v-if="entry.view.threadId !== undefined">
                  <p>
                    <RouterLink :to="threadHref(entry.view.threadId)">
                      View thread{{
                        entry.view.threadReplyCount === undefined
                          ? ""
                          : ` (${entry.view.threadReplyCount} replies)`
                      }}
                    </RouterLink>
                  </p>
                </template>
                <details v-else-if="canReplyInThread">
                  <summary>Reply in thread</summary>
                  <SecureMessageForm
                    :submit="submitThread(entry.item.message.id)"
                    :effective-protection="group.contentProtection"
                    :source-app="sourceApp"
                    :viewer-auth-sub="auth.user.sub"
                    :group-id="group.id"
                    :root-message-id="entry.item.message.id"
                    :own-wrap="ownWrap"
                    submit-label="Post first thread reply"
                    show-thread-label
                    :thread-labels="threadLabels"
                  />
                </details>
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

        <section class="message-section" aria-labelledby="send-heading">
          <h2 id="send-heading">Send a message</h2>
          <SecureMessageForm
            :submit="submitSend"
            :effective-protection="group.contentProtection"
            :source-app="sourceApp"
            :viewer-auth-sub="auth.user.sub"
            :group-id="group.id"
            :own-wrap="ownWrap"
            submit-label="Send message"
            :disabled-message="sendDisabled"
            @sent="load(false)"
          />
        </section>

        <section class="message-section" aria-labelledby="members-heading">
          <h2 id="members-heading">Members</h2>
          <p v-if="deleted && !e2ee" class="message-help">
            Deleted conversations may retain readable history.
          </p>
          <p v-if="e2ee" class="message-notice">
            Encrypted conversation membership is fixed. Deleted auth accounts remain on the
            immutable roster as inert entries; an absent sole owner can leave the conversation
            read-only. Operator recovery requires a documented manual SQL change or destructive
            message reset.
          </p>
          <template v-if="showMembers">
            <p v-if="memberRows.length === 0" class="message-empty">
              No member directory entries are available.
            </p>
            <ul v-else class="message-detail-list">
              <li
                v-for="entry in memberRows"
                :key="entry.member.authSub"
                class="message-detail-card"
              >
                <span class="message-sender">{{ entry.row.displayLabel }}</span>
                <template v-if="entry.row.username">
                  {{ " " }}<span>@{{ entry.row.username }}</span></template
                >
                {{ " " }}<span class="badge badge-guest">{{ entry.row.roleLabel }}</span> {{ " "
                }}<span class="message-meta-line">joined {{ entry.row.addedAtLabel }}</span>
              </li>
            </ul>
          </template>
          <p v-else class="message-help">This conversation's member directory is hidden.</p>
        </section>

        <section
          v-if="membershipRole === 'owner' && !deleted"
          class="message-section"
          aria-labelledby="manage-heading"
        >
          <h2 id="manage-heading">Conversation settings</h2>
          <h3>Name</h3>
          <form class="message-form" @submit.prevent="saveName">
            <div class="form-field">
              <label for="conversation-rename">Conversation name</label>
              <input id="conversation-rename" v-model="renameName" name="displayName" type="text" />
              <p v-if="isReservedGroupLabel(group.label)" class="form-hint">
                Clear this field to restore the computed direct conversation default.
              </p>
              <p v-else class="form-hint">A name is required for general conversations.</p>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn-primary" :disabled="renameForm.pending">
                {{ renameForm.pending ? "Saving..." : "Save name" }}
              </button>
            </div>
            <ActionMessage
              :state="renameForm.state"
              :pending="renameForm.pending"
              pending-text="Saving conversation name..."
              :success-text="renameForm.successText"
            />
          </form>
          <h3>Policy</h3>
          <form class="message-form" @submit.prevent="savePolicy">
            <div class="form-grid">
              <div class="form-field">
                <label for="conversation-post-policy">Posting policy</label>
                <select id="conversation-post-policy" v-model="postPolicy" name="postPolicy">
                  <option value="members">Any member can post</option>
                  <option value="owners">Owners only</option>
                </select>
              </div>
              <div class="form-field">
                <label for="conversation-limit">Member limit</label>
                <input
                  id="conversation-limit"
                  v-model="memberLimit"
                  name="memberLimit"
                  type="number"
                  min="1"
                  :max="memberLimitMax"
                />
              </div>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn-outline" :disabled="policyForm.pending">
                {{ policyForm.pending ? "Saving..." : "Save policy" }}
              </button>
            </div>
            <ActionMessage
              :state="policyForm.state"
              :pending="policyForm.pending"
              pending-text="Saving conversation policy..."
              :success-text="policyForm.successText"
            />
          </form>
          <template v-if="e2ee">
            <p class="message-notice">
              Adding or removing members is disabled for end-to-end encrypted conversations. Roles
              remain owner-managed metadata with a last-owner guard.
            </p>
          </template>
          <template v-else>
            <h3>Add members</h3>
            <form class="message-form" @submit.prevent="addMembers">
              <div class="form-field">
                <label for="conversation-add-members">Usernames</label>
                <textarea
                  id="conversation-add-members"
                  v-model="addUsernames"
                  name="usernames"
                  rows="2"
                />
                <p class="form-hint">Enter usernames separated by commas or new lines.</p>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn btn-outline" :disabled="addForm.pending">
                  {{ addForm.pending ? "Adding..." : "Add members" }}
                </button>
              </div>
              <ActionMessage
                :state="addForm.state"
                :pending="addForm.pending"
                pending-text="Adding members..."
                :success-text="addForm.successText"
              />
            </form>
            <h3>Remove members</h3>
            <form class="message-form" @submit.prevent="removeMembers">
              <div class="form-field">
                <label for="conversation-remove-members">Usernames</label>
                <textarea
                  id="conversation-remove-members"
                  v-model="removeUsernames"
                  name="usernames"
                  rows="2"
                />
                <p class="form-hint">Enter usernames separated by commas or new lines.</p>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn btn-outline" :disabled="removeForm.pending">
                  {{ removeForm.pending ? "Removing..." : "Remove members" }}
                </button>
              </div>
              <ActionMessage
                :state="removeForm.state"
                :pending="removeForm.pending"
                pending-text="Removing members..."
                :success-text="removeForm.successText"
              />
            </form>
          </template>
          <h3>Change a member role</h3>
          <form class="message-form" @submit.prevent="updateRole">
            <div class="form-grid">
              <div class="form-field">
                <label for="conversation-role-username">Username</label>
                <input
                  id="conversation-role-username"
                  v-model="roleUsername"
                  name="username"
                  type="text"
                  required
                />
              </div>
              <div class="form-field">
                <label for="conversation-role">Role</label>
                <select id="conversation-role" v-model="roleValue" name="role">
                  <option value="owner">Owner</option>
                  <option value="member">Member</option>
                </select>
              </div>
            </div>
            <div class="form-actions">
              <button type="submit" class="btn btn-outline" :disabled="roleForm.pending">
                {{ roleForm.pending ? "Updating..." : "Update role" }}
              </button>
            </div>
            <ActionMessage
              :state="roleForm.state"
              :pending="roleForm.pending"
              pending-text="Updating member role..."
              :success-text="roleForm.successText"
            />
          </form>
          <h3>Delete conversation</h3>
          <form class="message-inline-form" @submit.prevent="removeConversation">
            <button type="submit" class="btn btn-danger" :disabled="deleteAction.pending">
              {{ deleteAction.pending ? "Deleting..." : "Delete conversation" }}
            </button>
            <ActionMessage
              :state="deleteAction.state"
              :pending="deleteAction.pending"
              pending-text="Deleting conversation..."
            />
          </form>
        </section>
      </template>
    </div>
  </main>
</template>
