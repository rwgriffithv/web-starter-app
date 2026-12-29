<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { describeAuthError, saveAuthSettings } from "../api";
import type { AuthSettings, SettingDefinition } from "../types";

const props = defineProps<{ authSettings: AuthSettings }>();
const emit = defineEmits<{ saved: [] }>();

interface SettingGroup {
  title: string;
  description: string;
  defs: SettingDefinition[];
}

const GROUP_MATCHERS: { title: string; description: string; match: (key: string) => boolean }[] = [
  {
    title: "Token lifetimes",
    description: "Applies to newly issued tokens; existing tokens keep their lifetime.",
    match: (key) => key.endsWith("_ttl_seconds"),
  },
  {
    title: "Password work capacity",
    description:
      "Bounds concurrent password hashing and verification plus the waiting-request queue; full capacity returns password_busy.",
    match: (key) => key === "password_concurrency" || key === "password_queue",
  },
  {
    title: "Password policy",
    description: "Enforced on creation and password changes.",
    match: (key) => key === "password_min_length",
  },
  {
    title: "Rate limits",
    description: "Per client IP and per username, counted per window.",
    match: (key) => key.includes("rate_limit"),
  },
  {
    title: "Audit",
    description: "How long account audit events are retained.",
    match: (key) => key.startsWith("audit_"),
  },
];

const groups = computed<SettingGroup[]>(() => {
  const result: SettingGroup[] = GROUP_MATCHERS.map((matcher) => ({
    title: matcher.title,
    description: matcher.description,
    defs: [],
  }));
  const other: SettingDefinition[] = [];
  for (const definition of props.authSettings.definitions) {
    const index = GROUP_MATCHERS.findIndex((matcher) => matcher.match(definition.key));
    if (index === -1) other.push(definition);
    else result[index]?.defs.push(definition);
  }
  if (other.length > 0) {
    result.push({ title: "Other", description: "Settings not yet grouped.", defs: other });
  }
  return result.filter((group) => group.defs.length > 0);
});

const values = reactive<Record<string, string>>({});
const pending = ref(false);
const state = ref<ActionState | null>(null);

function resetValues(): void {
  for (const definition of props.authSettings.definitions) {
    values[definition.key] = String(
      props.authSettings.settings[definition.key] ?? definition.default,
    );
  }
}

watch(() => props.authSettings, resetValues, { immediate: true, deep: true });

function inputStep(definition: SettingDefinition): "1" | "any" {
  const integer =
    Number.isInteger(definition.default) &&
    Number.isInteger(definition.min) &&
    Number.isInteger(definition.max);
  return integer ? "1" : "any";
}

async function save(): Promise<void> {
  if (pending.value) return;
  const patch: Record<string, number> = {};
  const invalid: string[] = [];
  for (const definition of props.authSettings.definitions) {
    const raw = (values[definition.key] ?? "").trim();
    const parsed = Number(raw);
    if (raw === "" || !Number.isFinite(parsed)) {
      invalid.push(definition.key);
      continue;
    }
    patch[definition.key] = parsed;
  }
  if (invalid.length > 0) {
    state.value = { success: false, error: `Invalid value for: ${invalid.join(", ")}.` };
    return;
  }
  if (Object.keys(patch).length === 0) {
    state.value = { success: false, error: "No settings provided." };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    await saveAuthSettings(patch);
    state.value = { success: true };
    emit("saved");
  } catch (caught) {
    state.value = {
      success: false,
      error: describeAuthError(caught, "Failed to update auth settings."),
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
  <form class="auth-settings-form" @submit.prevent="onSubmit">
    <fieldset v-for="group in groups" :key="group.title" class="settings-group">
      <legend>{{ group.title }}</legend>
      <p class="group-description">{{ group.description }}</p>
      <div class="form-grid">
        <div v-for="def in group.defs" :key="def.key" class="form-field">
          <label :for="`setting_${def.key}`">
            {{ def.label }}{{ def.unit ? ` (${def.unit})` : "" }}
          </label>
          <input
            :id="`setting_${def.key}`"
            v-model="values[def.key]"
            :name="`setting_${def.key}`"
            type="number"
            :min="def.min"
            :max="def.max"
            :step="inputStep(def)"
          />
          <p class="form-hint">{{ def.key }} · {{ def.min }}–{{ def.max }}</p>
        </div>
      </div>
    </fieldset>

    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Saving auth settings..."
      success-text="Saved."
    />
  </form>
</template>

<style scoped>
.auth-settings-form {
  max-width: 56rem;
}

.group-description {
  margin-bottom: var(--space-3);
  color: var(--color-muted);
  font-size: var(--text-xs);
  line-height: 1.5;
}
</style>
