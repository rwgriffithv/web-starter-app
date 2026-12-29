<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { runAdminMessageGc } from "../admin-api";
import { UNRECOGNIZED_MESSAGE, type GcResult } from "../admin-types";

const props = withDefaults(defineProps<{ confirm?: (message: string) => boolean }>(), {
  confirm: (message: string) => window.confirm(message),
});
const emit = defineEmits<{ completed: [] }>();

const GC_COUNT_FIELDS: ReadonlyArray<{ key: keyof GcResult; label: string }> = [
  { key: "deliveriesPurged", label: "Deliveries purged" },
  { key: "messagesPurged", label: "Messages purged" },
  { key: "emailJobsPurged", label: "Email jobs purged" },
  { key: "audiencesPurged", label: "Audiences purged" },
  { key: "tombstonesCreated", label: "Tombstones created" },
  { key: "tombstonesPurged", label: "Tombstones purged" },
  { key: "verificationHashesCleared", label: "Verification hashes cleared" },
  { key: "moderationWarningsPurged", label: "Moderation warnings purged" },
  { key: "moderationEventsPurged", label: "Moderation events purged" },
];

const state = ref<ActionState | null>(null);
const result = ref<GcResult | null>(null);
const pending = ref(false);

async function onSubmit(): Promise<void> {
  if (pending.value) return;
  const confirmed = props.confirm(
    "Run message cleanup now? Soft-deleted or expired deliveries and old terminal email jobs will be permanently purged.",
  );
  if (!confirmed) return;
  pending.value = true;
  state.value = null;
  result.value = null;
  try {
    const outcome = await runAdminMessageGc();
    if (outcome.success && outcome.result !== undefined) {
      state.value = { success: true };
      result.value = outcome.result;
      emit("completed");
    } else {
      state.value = { success: false, error: outcome.error ?? UNRECOGNIZED_MESSAGE };
    }
  } catch {
    state.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div>
    <p>
      Retention cleanup permanently purges soft-deleted or expired deliveries, old terminal email
      jobs, and unreferenced audiences past their retention window. Deliveries with pending or
      sending email jobs are skipped.
    </p>
    <form @submit.prevent="onSubmit">
      <div class="form-actions">
        <button type="submit" class="btn btn-outline" :disabled="pending">
          {{ pending ? "Running cleanup..." : "Run cleanup" }}
        </button>
      </div>
      <ActionMessage
        :state="state"
        :pending="pending"
        pending-text="Running message cleanup..."
        success-text="Cleanup completed."
      />
    </form>
    <dl
      v-if="state?.success && result"
      class="message-meta-list message-gc-result"
      aria-label="Cleanup result"
    >
      <div v-for="field in GC_COUNT_FIELDS" :key="field.key" class="message-gc-row">
        <dt>{{ field.label }}</dt>
        <dd>{{ result[field.key] }}</dd>
      </div>
    </dl>
  </div>
</template>
