<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { saveAdminLabelCatalog } from "../admin-api";
import {
  UNRECOGNIZED_MESSAGE,
  validateLabelCatalogFormFields,
  type MessageGroupLabelConfig,
  type MessageLabelCatalog,
  type MessageThreadLabelConfig,
} from "../admin-types";

interface GroupRow {
  key: string;
  label: string;
  displayName: string;
  postPolicy: string;
  memberVisibility: string;
  createPolicy: string;
  memberLimit: string;
}

interface ThreadRow {
  key: string;
  label: string;
  displayName: string;
}

type GroupRowFields = Omit<GroupRow, "key">;
type ThreadRowFields = Omit<ThreadRow, "key">;

const props = defineProps<{
  catalog: MessageLabelCatalog;
  nonAdminCap: number;
  maxGroups: number;
  maxThreads: number;
}>();
const emit = defineEmits<{ saved: [] }>();

function groupRowsFromCatalog(
  groups: readonly MessageGroupLabelConfig[],
  previous: readonly GroupRow[] = [],
): GroupRow[] {
  return groups.map((group, index) => ({
    key: previous[index]?.key ?? `group-initial-${index}`,
    label: group.label,
    displayName: group.displayName,
    postPolicy: group.postPolicy,
    memberVisibility: group.memberVisibility,
    createPolicy: group.createPolicy,
    memberLimit: group.memberLimit === undefined ? "" : String(group.memberLimit),
  }));
}

function threadRowsFromCatalog(
  threads: readonly MessageThreadLabelConfig[],
  previous: readonly ThreadRow[] = [],
): ThreadRow[] {
  return threads.map((thread, index) => ({
    key: previous[index]?.key ?? `thread-initial-${index}`,
    label: thread.label,
    displayName: thread.displayName,
  }));
}

function moveRow<T>(rows: readonly T[], index: number, offset: -1 | 1): T[] {
  const target = index + offset;
  if (target < 0 || target >= rows.length) return [...rows];
  const next = [...rows];
  const [row] = next.splice(index, 1);
  if (row === undefined) return next;
  next.splice(target, 0, row);
  return next;
}

function newGroupRow(key: string): GroupRow {
  return {
    key,
    label: "",
    displayName: "",
    postPolicy: "members",
    memberVisibility: "members",
    createPolicy: "users",
    memberLimit: "",
  };
}

function newThreadRow(key: string): ThreadRow {
  return { key, label: "", displayName: "" };
}

const groupRows = ref<GroupRow[]>(groupRowsFromCatalog(props.catalog.groups));
const threadRows = ref<ThreadRow[]>(threadRowsFromCatalog(props.catalog.threads));
const cap = ref(String(props.nonAdminCap));
const state = ref<ActionState | null>(null);
const pending = ref(false);
let newRowSequence = 0;

function nextNewRowKey(prefix: "group" | "thread"): string {
  newRowSequence += 1;
  return `${prefix}-new-${newRowSequence}`;
}

function updateGroupRow(index: number, patch: Partial<GroupRowFields>): void {
  groupRows.value = groupRows.value.map((row, rowIndex) =>
    rowIndex === index ? { ...row, ...patch } : row,
  );
}

function updateThreadRow(index: number, patch: Partial<ThreadRowFields>): void {
  threadRows.value = threadRows.value.map((row, rowIndex) =>
    rowIndex === index ? { ...row, ...patch } : row,
  );
}

function onGroupInput(index: number, field: keyof GroupRowFields, event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) {
    updateGroupRow(index, { [field]: target.value });
  }
}

function onThreadInput(index: number, field: keyof ThreadRowFields, event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    updateThreadRow(index, { [field]: target.value });
  }
}

function onCapInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) cap.value = target.value;
}

function addGroupRow(): void {
  if (groupRows.value.length >= props.maxGroups) return;
  groupRows.value = [...groupRows.value, newGroupRow(nextNewRowKey("group"))];
}

function addThreadRow(): void {
  if (threadRows.value.length >= props.maxThreads) return;
  threadRows.value = [...threadRows.value, newThreadRow(nextNewRowKey("thread"))];
}

function moveGroupRow(index: number, offset: -1 | 1): void {
  groupRows.value = moveRow(groupRows.value, index, offset);
}

function moveThreadRow(index: number, offset: -1 | 1): void {
  threadRows.value = moveRow(threadRows.value, index, offset);
}

function removeGroupRow(index: number): void {
  groupRows.value = groupRows.value.filter((_, rowIndex) => rowIndex !== index);
}

function removeThreadRow(index: number): void {
  threadRows.value = threadRows.value.filter((_, rowIndex) => rowIndex !== index);
}

async function onSubmit(): Promise<void> {
  if (pending.value) return;
  const fields: Record<string, string> = {};
  groupRows.value.forEach((row, index) => {
    fields[`groups.${index}.label`] = row.label;
    fields[`groups.${index}.displayName`] = row.displayName;
    fields[`groups.${index}.postPolicy`] = row.postPolicy;
    fields[`groups.${index}.memberVisibility`] = row.memberVisibility;
    fields[`groups.${index}.createPolicy`] = row.createPolicy;
    fields[`groups.${index}.memberLimit`] = row.memberLimit;
  });
  threadRows.value.forEach((row, index) => {
    fields[`threads.${index}.label`] = row.label;
    fields[`threads.${index}.displayName`] = row.displayName;
  });
  fields.nonAdminCap = cap.value;

  const validation = validateLabelCatalogFormFields(fields);
  if (!validation.ok) {
    state.value = { success: false, error: validation.error };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    const result = await saveAdminLabelCatalog(fields);
    if (!result.success) {
      state.value = { success: false, error: result.error ?? UNRECOGNIZED_MESSAGE };
      return;
    }
    const savedCatalog = result.catalog ?? validation.catalog;
    const savedCap = result.nonAdminCap ?? validation.nonAdminCap;
    groupRows.value = groupRowsFromCatalog(savedCatalog.groups, groupRows.value);
    threadRows.value = threadRowsFromCatalog(savedCatalog.threads, threadRows.value);
    cap.value = String(savedCap);
    state.value = { success: true };
    emit("saved");
  } catch {
    state.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-form message-label-form" noValidate @submit.prevent="onSubmit">
    <section class="message-label-editor" aria-labelledby="message-label-groups-heading">
      <h3 id="message-label-groups-heading">
        Group labels ({{ groupRows.length }}/{{ maxGroups }})
      </h3>
      <p class="form-hint">
        Labels are lowercase tokens (for example, team.chat). The token "direct" is reserved for
        direct conversations. Display names are shown in the UI; row order controls the conversation
        label selector order.
      </p>
      <p v-if="groupRows.length === 0" class="message-empty">No group labels configured.</p>
      <div v-else class="message-label-rows">
        <fieldset v-for="(row, index) in groupRows" :key="row.key" class="message-label-row">
          <legend>Group {{ index + 1 }}</legend>
          <div class="message-label-actions">
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :disabled="index === 0"
              :aria-label="`Move group ${index + 1} up`"
              @click="moveGroupRow(index, -1)"
            >
              Move up
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :disabled="index === groupRows.length - 1"
              :aria-label="`Move group ${index + 1} down`"
              @click="moveGroupRow(index, 1)"
            >
              Move down
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :aria-label="`Remove group ${index + 1}`"
              @click="removeGroupRow(index)"
            >
              Remove
            </button>
          </div>
          <div class="form-grid">
            <div class="form-field">
              <label :for="`message-label-${row.key}-label`">
                Group {{ index + 1 }} label token
              </label>
              <input
                :id="`message-label-${row.key}-label`"
                :name="`groups.${index}.label`"
                type="text"
                :value="row.label"
                required
                spellcheck="false"
                @input="onGroupInput(index, 'label', $event)"
              />
            </div>
            <div class="form-field">
              <label :for="`message-label-${row.key}-display-name`">
                Group {{ index + 1 }} display name
              </label>
              <input
                :id="`message-label-${row.key}-display-name`"
                :name="`groups.${index}.displayName`"
                type="text"
                :value="row.displayName"
                required
                @input="onGroupInput(index, 'displayName', $event)"
              />
            </div>
            <div class="form-field">
              <label :for="`message-label-${row.key}-post-policy`">
                Group {{ index + 1 }} who can post
              </label>
              <select
                :id="`message-label-${row.key}-post-policy`"
                :name="`groups.${index}.postPolicy`"
                :value="row.postPolicy"
                required
                @change="onGroupInput(index, 'postPolicy', $event)"
              >
                <option value="members">Any member can post</option>
                <option value="owners">Owners only</option>
              </select>
            </div>
            <div class="form-field">
              <label :for="`message-label-${row.key}-member-visibility`">
                Group {{ index + 1 }} who can see members
              </label>
              <select
                :id="`message-label-${row.key}-member-visibility`"
                :name="`groups.${index}.memberVisibility`"
                :value="row.memberVisibility"
                required
                @change="onGroupInput(index, 'memberVisibility', $event)"
              >
                <option value="members">Members can view the member list</option>
                <option value="owners">Owners only</option>
              </select>
            </div>
            <div class="form-field">
              <label :for="`message-label-${row.key}-create-policy`">
                Group {{ index + 1 }} who can create
              </label>
              <select
                :id="`message-label-${row.key}-create-policy`"
                :name="`groups.${index}.createPolicy`"
                :value="row.createPolicy"
                required
                @change="onGroupInput(index, 'createPolicy', $event)"
              >
                <option value="users">Members can create</option>
                <option value="admin">Admins only</option>
              </select>
            </div>
            <div class="form-field">
              <label :for="`message-label-${row.key}-member-limit`">
                Group {{ index + 1 }} fallback member limit (optional)
              </label>
              <input
                :id="`message-label-${row.key}-member-limit`"
                :name="`groups.${index}.memberLimit`"
                type="number"
                min="1"
                max="1000000"
                step="1"
                :value="row.memberLimit"
                placeholder="No label-specific limit"
                @input="onGroupInput(index, 'memberLimit', $event)"
              />
              <p class="form-hint">
                1–1,000,000; leave blank to use no label-specific fallback limit.
              </p>
            </div>
          </div>
        </fieldset>
      </div>
      <button
        type="button"
        class="btn btn-outline btn-sm message-label-add"
        :disabled="groupRows.length >= maxGroups"
        @click="addGroupRow"
      >
        Add group label
      </button>
    </section>

    <section class="message-label-editor" aria-labelledby="message-label-threads-heading">
      <h3 id="message-label-threads-heading">
        Thread labels ({{ threadRows.length }}/{{ maxThreads }})
      </h3>
      <p class="form-hint">
        Thread labels are offered as optional context on first-reply thread forms. Display names
        resolve in message views; unknown labels fall back to their token.
      </p>
      <p v-if="threadRows.length === 0" class="message-empty">No thread labels configured.</p>
      <div v-else class="message-label-rows">
        <fieldset v-for="(row, index) in threadRows" :key="row.key" class="message-label-row">
          <legend>Thread {{ index + 1 }}</legend>
          <div class="message-label-actions">
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :disabled="index === 0"
              :aria-label="`Move thread ${index + 1} up`"
              @click="moveThreadRow(index, -1)"
            >
              Move up
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :disabled="index === threadRows.length - 1"
              :aria-label="`Move thread ${index + 1} down`"
              @click="moveThreadRow(index, 1)"
            >
              Move down
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :aria-label="`Remove thread ${index + 1}`"
              @click="removeThreadRow(index)"
            >
              Remove
            </button>
          </div>
          <div class="form-grid">
            <div class="form-field">
              <label :for="`message-label-${row.key}-label`">
                Thread {{ index + 1 }} label token
              </label>
              <input
                :id="`message-label-${row.key}-label`"
                :name="`threads.${index}.label`"
                type="text"
                :value="row.label"
                required
                spellcheck="false"
                @input="onThreadInput(index, 'label', $event)"
              />
            </div>
            <div class="form-field">
              <label :for="`message-label-${row.key}-display-name`">
                Thread {{ index + 1 }} display name
              </label>
              <input
                :id="`message-label-${row.key}-display-name`"
                :name="`threads.${index}.displayName`"
                type="text"
                :value="row.displayName"
                required
                @input="onThreadInput(index, 'displayName', $event)"
              />
            </div>
          </div>
        </fieldset>
      </div>
      <button
        type="button"
        class="btn btn-outline btn-sm message-label-add"
        :disabled="threadRows.length >= maxThreads"
        @click="addThreadRow"
      >
        Add thread label
      </button>
    </section>

    <div class="form-field">
      <label for="message-non-admin-cap">Non-admin group member limit cap</label>
      <input
        id="message-non-admin-cap"
        name="nonAdminCap"
        type="number"
        min="1"
        max="1000"
        step="1"
        :value="cap"
        @input="onCapInput"
      />
      <p class="form-hint">1–1,000; bounds non-admin group creation and membership.</p>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save label catalog" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Saving label catalog..."
      success-text="Label catalog saved."
    />
  </form>
</template>
