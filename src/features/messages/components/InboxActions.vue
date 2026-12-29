<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { deleteInbox, setInboxState } from "../api";
import { displayError } from "../errors";
import type { DeliveryState } from "../types";

const props = defineProps<{
  id: string;
  state: DeliveryState;
}>();

const emit = defineEmits<{ changed: [state: DeliveryState] }>();
const router = useRouter();

interface Transition {
  label: string;
  pendingLabel: string;
  state: DeliveryState;
}

function transitionsFor(state: DeliveryState): Transition[] {
  switch (state) {
    case "unread":
      return [
        { label: "Mark read", pendingLabel: "Marking read...", state: "read" },
        { label: "Archive", pendingLabel: "Archiving...", state: "archived" },
      ];
    case "read":
      return [
        { label: "Mark unread", pendingLabel: "Marking unread...", state: "unread" },
        { label: "Archive", pendingLabel: "Archiving...", state: "archived" },
      ];
    case "archived":
      return [
        { label: "Mark read", pendingLabel: "Marking read...", state: "read" },
        { label: "Mark unread", pendingLabel: "Marking unread...", state: "unread" },
      ];
  }
}

const currentState = ref<DeliveryState>(props.state);
const pending = ref<"transition" | "delete" | null>(null);
const actionState = ref<ActionState | null>(null);

watch(
  () => props.state,
  (next) => {
    currentState.value = next;
  },
);

const transitions = computed(() => transitionsFor(currentState.value));
const pendingText = computed(() => {
  if (pending.value === "transition") return "Updating message...";
  if (pending.value === "delete") return "Deleting message...";
  return "";
});

async function applyTransition(next: DeliveryState): Promise<void> {
  if (pending.value !== null) return;
  pending.value = "transition";
  actionState.value = null;
  try {
    const result = await setInboxState(props.id, next);
    if (result.error) {
      actionState.value = { success: false, error: result.error };
      return;
    }
    currentState.value = next;
    emit("changed", next);
  } catch (caught) {
    actionState.value = { success: false, error: displayError(caught) };
  } finally {
    pending.value = null;
  }
}

async function remove(): Promise<void> {
  if (pending.value !== null) return;
  if (!window.confirm("Delete this message?")) return;
  pending.value = "delete";
  actionState.value = null;
  try {
    const result = await deleteInbox(props.id);
    if (result.error) {
      actionState.value = { success: false, error: result.error };
      return;
    }
    await router.push("/messages/inbox");
  } catch (caught) {
    actionState.value = { success: false, error: displayError(caught) };
  } finally {
    pending.value = null;
  }
}
</script>

<template>
  <div class="message-actions">
    <div class="message-action-buttons">
      <button
        v-for="transition in transitions"
        :key="transition.state"
        type="button"
        class="btn btn-outline"
        :disabled="pending !== null"
        @click="applyTransition(transition.state)"
      >
        {{ pending === "transition" ? transition.pendingLabel : transition.label }}
      </button>
      <button type="button" class="btn btn-outline" :disabled="pending !== null" @click="remove">
        {{ pending === "delete" ? "Deleting..." : "Delete" }}
      </button>
    </div>
    <ActionMessage :state="actionState" :pending="pending !== null" :pending-text="pendingText" />
  </div>
</template>
