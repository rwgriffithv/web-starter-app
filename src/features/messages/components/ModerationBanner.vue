<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { dismissModerationWarning } from "../api";
import { displayError } from "../errors";
import { formatUtcTimestamp } from "../format";
import type { ModerationActiveBan, ModerationUserWarning } from "../types";

const props = defineProps<{
  activeBan: ModerationActiveBan | null;
  warnings: ModerationUserWarning[];
}>();

const emit = defineEmits<{ updated: [] }>();

const dismissed = ref<Set<string>>(new Set());
const pendingId = ref<string | null>(null);
const itemErrors = ref<Record<string, string>>({});

watch(
  () => props.warnings.map((warning) => warning.id),
  (ids) => {
    if (dismissed.value.size === 0) return;
    const current = new Set(ids);
    const next = new Set([...dismissed.value].filter((id) => current.has(id)));
    if (next.size !== dismissed.value.size) dismissed.value = next;
  },
);

const visibleWarnings = computed(() =>
  props.warnings.filter((warning) => !dismissed.value.has(warning.id)),
);

async function dismiss(warningId: string): Promise<void> {
  if (pendingId.value !== null) return;
  pendingId.value = warningId;
  const nextErrors = { ...itemErrors.value };
  delete nextErrors[warningId];
  itemErrors.value = nextErrors;
  try {
    await dismissModerationWarning(warningId);
    dismissed.value = new Set([...dismissed.value, warningId]);
    emit("updated");
  } catch (error) {
    itemErrors.value = { ...itemErrors.value, [warningId]: displayError(error) };
  } finally {
    pendingId.value = null;
  }
}
</script>

<template>
  <aside
    v-if="activeBan !== null || visibleWarnings.length > 0"
    class="moderation-banner"
    aria-labelledby="moderation-banner-heading"
  >
    <h2 id="moderation-banner-heading">Messaging moderation</h2>
    <div v-if="activeBan !== null" class="moderation-ban-notice" role="alert">
      <p>
        Messaging is restricted for your account until
        {{ formatUtcTimestamp(activeBan.bannedUntil) }}. You can still read messages and manage
        notification settings, but sending and conversation changes are blocked until the ban ends.
      </p>
      <p v-if="activeBan.reason" class="moderation-ban-reason">Reason: {{ activeBan.reason }}</p>
    </div>
    <div v-if="visibleWarnings.length > 0" class="moderation-warnings">
      <h3>Unacknowledged warnings</h3>
      <p class="message-help">
        Review these moderation warnings and dismiss each one after reading it.
      </p>
      <ul class="moderation-warning-list">
        <li v-for="warning in visibleWarnings" :key="warning.id" class="moderation-warning-item">
          <div>
            <p class="moderation-warning-reason">{{ warning.reason }}</p>
            <p class="message-help">Warning issued {{ formatUtcTimestamp(warning.createdAt) }}</p>
          </div>
          <button
            type="button"
            class="btn btn-outline"
            :disabled="pendingId === warning.id"
            title="Dismiss this moderation warning"
            @click="dismiss(warning.id)"
          >
            {{ pendingId === warning.id ? "Dismissing..." : "Dismiss warning" }}
          </button>
          <p v-if="itemErrors[warning.id]" class="message-error" role="alert">
            {{ itemErrors[warning.id] }}
          </p>
        </li>
      </ul>
    </div>
  </aside>
</template>
