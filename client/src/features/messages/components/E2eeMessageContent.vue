<script setup lang="ts">
import { ref, watch } from "vue";
import {
  decryptE2eeEnvelope,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";
import type { MessageWrapFields } from "@/lib/message-crypto-protocol";
import { DELETED_E2EE_HISTORY_MESSAGE } from "../errors";
import { safeHttpUrl } from "../format";

const props = defineProps<{
  envelope: string;
  sourceApp: string;
  groupId?: string | undefined;
  rootMessageId?: string | undefined;
  viewerAuthSub: string;
  ownWrap?: MessageWrapFields | null | undefined;
  groupDeleted?: boolean;
}>();

interface DecryptedContent {
  subject: string;
  body: string;
  actionUrl?: string;
  data?: unknown;
}

const content = ref<DecryptedContent | null>(null);
const error = ref<string | null>(null);
let generation = 0;

async function run(): Promise<void> {
  const current = ++generation;
  content.value = null;
  error.value = null;
  if (props.groupDeleted === true) {
    error.value = DELETED_E2EE_HISTORY_MESSAGE;
    return;
  }
  if (!props.ownWrap || !props.groupId) {
    error.value = "Encrypted message — no conversation key is available for your account here.";
    return;
  }
  try {
    const local = await loadLocalIdentity(props.viewerAuthSub);
    if (!local) {
      error.value =
        "Encrypted message — restore your encryption identity on this device to view it.";
      return;
    }
    const groupKey = await unwrapGroupKey(props.ownWrap, local.privateIdentity);
    const payload = await decryptE2eeEnvelope(props.envelope, groupKey, {
      sourceApp: props.sourceApp,
      groupId: props.groupId,
      ...(props.rootMessageId === undefined ? {} : { rootMessageId: props.rootMessageId }),
    });
    if (current !== generation) return;
    content.value = {
      subject: payload.subject,
      body: payload.body,
      ...(payload.actionUrl === undefined ? {} : { actionUrl: payload.actionUrl }),
      ...(payload.data === undefined ? {} : { data: payload.data }),
    };
  } catch {
    if (current === generation) {
      error.value = "Encrypted message — unable to decrypt with the available key on this device.";
    }
  }
}

watch(
  () => [
    props.envelope,
    props.sourceApp,
    props.groupId,
    props.rootMessageId,
    props.viewerAuthSub,
    props.ownWrap,
    props.groupDeleted,
  ],
  () => {
    void run();
  },
  { immediate: true },
);
</script>

<template>
  <p v-if="error" class="message-notice">{{ error }}</p>
  <p v-else-if="!content" class="message-meta">Decrypting encrypted message...</p>
  <template v-else>
    <h3>{{ content.subject }}</h3>
    <div class="message-body">{{ content.body }}</div>
    <p v-if="safeHttpUrl(content.actionUrl)">
      <a
        :href="safeHttpUrl(content.actionUrl) ?? undefined"
        rel="noopener noreferrer"
        target="_blank"
      >
        Open link
      </a>
    </p>
    <pre v-if="content.data !== undefined" class="message-data">{{
      JSON.stringify(content.data, null, 2)
    }}</pre>
  </template>
</template>
