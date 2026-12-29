<script setup lang="ts">
import { ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { updateSiteName } from "@/features/site/api";
import { useSiteStore } from "@/features/site/store";
import { describeAuthError } from "@/features/auth/api";

const SITE_NAME_MAX_LENGTH = 128;

const props = defineProps<{ siteName: string }>();
const emit = defineEmits<{ saved: [siteName: string] }>();

const site = useSiteStore();
const input = ref(props.siteName);
const pending = ref(false);
const state = ref<ActionState | null>(null);

watch(
  () => props.siteName,
  (value) => {
    input.value = value;
  },
);

async function save(): Promise<void> {
  if (pending.value) return;
  const name = input.value.trim();
  if (!name) {
    state.value = { success: false, error: "Site name is required." };
    return;
  }
  if (name.length > SITE_NAME_MAX_LENGTH) {
    state.value = {
      success: false,
      error: `Site name must be ${SITE_NAME_MAX_LENGTH} characters or fewer.`,
    };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    await updateSiteName(name);
    site.config = { ...site.config, siteName: name };
    state.value = { success: true };
    emit("saved", name);
  } catch (caught) {
    state.value = {
      success: false,
      error: describeAuthError(caught, "Failed to save the site name."),
    };
  } finally {
    pending.value = false;
  }
}

function onSubmit(): void {
  void save();
}
</script>

<template>
  <form class="form-narrow" @submit.prevent="onSubmit">
    <div class="form-field">
      <label for="site-name-input">Application name</label>
      <input
        id="site-name-input"
        v-model="input"
        type="text"
        name="siteName"
        :maxlength="SITE_NAME_MAX_LENGTH"
      />
      <p class="form-hint">Current name: {{ props.siteName }}</p>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Saving site name..."
      success-text="Saved."
    />
  </form>
</template>
