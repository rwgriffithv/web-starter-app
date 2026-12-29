<script setup lang="ts">
import { ref, watch } from "vue";
import ActionMessage, { type ActionState } from "@/components/ui/ActionMessage.vue";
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
  <form @submit.prevent="onSubmit">
    <div class="field-block">
      <h3>Application Name</h3>
      <p class="current-name">{{ props.siteName }}</p>
      <input
        v-model="input"
        type="text"
        name="siteName"
        :maxlength="SITE_NAME_MAX_LENGTH"
        aria-label="Application name"
      />
    </div>
    <button type="submit" class="btn btn-primary" :disabled="pending">Save</button>
    <ActionMessage :state="state" />
  </form>
</template>

<style scoped>
.field-block {
  margin-bottom: 1.5rem;
}

h3 {
  font-size: 0.9rem;
  font-weight: 600;
  margin-bottom: 0.25rem;
}

.current-name {
  font-size: 0.8rem;
  color: var(--color-muted);
  margin-bottom: 0.5rem;
}

input {
  width: 100%;
  box-sizing: border-box;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font-size: 0.875rem;
}
</style>
