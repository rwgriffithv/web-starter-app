<script setup lang="ts">
import { reactive, ref, watch } from "vue";
import { addMute, removeMute, savePreferences } from "../api";
import { displayError } from "../errors";
import type {
  MuteCandidateView,
  MuteCategory,
  MutedSenderView,
  NotificationPreferences,
} from "../types";

const props = defineProps<{
  preferences: {
    direct: boolean;
    group: boolean;
    thread: boolean;
  };
  muted: Record<MuteCategory, MutedSenderView[]>;
  candidates: Record<MuteCategory, MuteCandidateView[]>;
}>();

const emit = defineEmits<{ updated: [] }>();

const categories: Array<{
  category: MuteCategory;
  title: string;
  description: string;
}> = [
  {
    category: "direct",
    title: "Muted senders — direct",
    description: "Mute specific senders from direct-message notification emails.",
  },
  {
    category: "group",
    title: "Muted senders — group",
    description: "Mute specific senders from group-message notification emails.",
  },
  {
    category: "thread",
    title: "Muted senders — threads",
    description: "Mute specific senders from thread-reply notification emails.",
  },
];

const direct = ref(props.preferences.direct);
const group = ref(props.preferences.group);
const thread = ref(props.preferences.thread);

watch(
  () => props.preferences,
  (next) => {
    direct.value = next.direct;
    group.value = next.group;
    thread.value = next.thread;
  },
  { deep: true },
);

const mutedLocal = reactive<Record<MuteCategory, MutedSenderView[]>>({
  direct: [...props.muted.direct],
  group: [...props.muted.group],
  thread: [...props.muted.thread],
});

watch(
  () => props.muted,
  (next) => {
    mutedLocal.direct = [...next.direct];
    mutedLocal.group = [...next.group];
    mutedLocal.thread = [...next.thread];
  },
  { deep: true },
);

const selections = reactive<Record<MuteCategory, string>>({
  direct: "0",
  group: "0",
  thread: "0",
});

watch(
  () => props.candidates,
  (next) => {
    for (const category of ["direct", "group", "thread"] as const) {
      const list = next[category];
      const current = selections[category];
      if (!list.some((candidate) => String(candidate.index) === current)) {
        selections[category] = list.length > 0 ? String(list[0]!.index) : "0";
      }
    }
  },
  { deep: true, immediate: true },
);

const savePending = ref(false);
const saveError = ref<string | null>(null);
const saveMessage = ref<string | null>(null);

const pendingAdd = ref<MuteCategory | null>(null);
const pendingRemove = ref<MuteCategory | null>(null);
const muteError = reactive<Record<MuteCategory, string | null>>({
  direct: null,
  group: null,
  thread: null,
});
const muteMessage = reactive<Record<MuteCategory, string | null>>({
  direct: null,
  group: null,
  thread: null,
});

async function save(): Promise<void> {
  if (savePending.value) return;
  savePending.value = true;
  saveError.value = null;
  saveMessage.value = null;
  try {
    const payload: NotificationPreferences = {
      direct: direct.value,
      group: group.value,
      thread: thread.value,
      mutedDirect: mutedLocal.direct.map((entry) => entry.authSub),
      mutedGroup: mutedLocal.group.map((entry) => entry.authSub),
      mutedThread: mutedLocal.thread.map((entry) => entry.authSub),
    };
    void payload;
    const result = await savePreferences({
      direct: direct.value,
      group: group.value,
      thread: thread.value,
    });
    if (result.error) {
      saveError.value = result.error;
      return;
    }
    if (result.preferences) {
      direct.value = result.preferences.direct;
      group.value = result.preferences.group;
      thread.value = result.preferences.thread;
    }
    saveMessage.value = "Notification preferences saved.";
    emit("updated");
  } catch (caught) {
    saveError.value = displayError(caught);
  } finally {
    savePending.value = false;
  }
}

function selectedCandidate(category: MuteCategory): MuteCandidateView | undefined {
  const list = props.candidates[category];
  const selected = selections[category];
  return list.find((candidate) => String(candidate.index) === selected) ?? list[0];
}

async function addFor(category: MuteCategory): Promise<void> {
  if (pendingAdd.value !== null || pendingRemove.value !== null) return;
  const candidate = selectedCandidate(category);
  if (candidate === undefined) {
    muteError[category] = "That sender is no longer available.";
    return;
  }
  pendingAdd.value = category;
  muteError[category] = null;
  muteMessage[category] = null;
  try {
    const result = await addMute(category, candidate.index);
    if (result.error) {
      muteError[category] = result.error;
      return;
    }
    if (candidate.authSub !== undefined) {
      const current = mutedLocal[category];
      if (!current.some((entry) => entry.authSub === candidate.authSub)) {
        current.push({
          index: current.length,
          authSub: candidate.authSub,
          label: candidate.label,
          ...(candidate.username === undefined ? {} : { username: candidate.username }),
        });
      }
    } else {
      emit("updated");
    }
    muteMessage[category] = "Sender muted for this category.";
  } catch (caught) {
    muteError[category] = displayError(caught);
  } finally {
    pendingAdd.value = null;
  }
}

async function removeFor(category: MuteCategory, entry: MutedSenderView): Promise<void> {
  if (pendingAdd.value !== null || pendingRemove.value !== null) return;
  pendingRemove.value = category;
  muteError[category] = null;
  muteMessage[category] = null;
  try {
    const result = await removeMute(entry.authSub, category, entry.index);
    if (result.error) {
      muteError[category] = result.error;
      return;
    }
    mutedLocal[category] = mutedLocal[category]
      .filter((candidate) => candidate !== entry)
      .map((candidate, index) => ({ ...candidate, index }));
    muteMessage[category] = "Sender unmuted for this category.";
    emit("updated");
  } catch (caught) {
    muteError[category] = displayError(caught);
  } finally {
    pendingRemove.value = null;
  }
}

function muteStatus(category: MuteCategory): string {
  if (pendingAdd.value === category || pendingRemove.value === category) {
    return "Updating mute list...";
  }
  return muteError[category] ?? muteMessage[category] ?? "";
}

function saveStatus(): string {
  if (savePending.value) return "Saving notification preferences...";
  return saveError.value ?? saveMessage.value ?? "";
}
</script>

<template>
  <section class="message-section" aria-labelledby="notification-preferences-heading">
    <h2 id="notification-preferences-heading">Email notifications</h2>
    <p class="message-help">
      Email notifications are metadata-only: sender name, notification type, time, and an app link,
      never message content. Email requires a verified notification address.
    </p>
    <form class="message-form" @submit.prevent="save">
      <input type="hidden" name="preferencesPresent" value="1" />
      <div class="form-group">
        <label>
          <input v-model="direct" type="checkbox" name="direct" value="true" />
          Direct messages
        </label>
      </div>
      <div class="form-group">
        <label>
          <input v-model="group" type="checkbox" name="group" value="true" />
          Group messages
        </label>
      </div>
      <div class="form-group">
        <label>
          <input v-model="thread" type="checkbox" name="thread" value="true" />
          Thread replies
        </label>
      </div>
      <p class="message-help">
        There is no separate master switch; disabling all three categories turns notification emails
        off.
      </p>
      <button type="submit" class="btn btn-primary" :disabled="savePending">
        {{ savePending ? "Saving..." : "Save notification preferences" }}
      </button>
      <p class="message-status" aria-live="polite">{{ saveStatus() }}</p>
    </form>
  </section>

  <section
    v-for="entry in categories"
    :key="entry.category"
    class="message-section"
    :aria-labelledby="`mute-${entry.category}-heading`"
  >
    <h3 :id="`mute-${entry.category}-heading`">{{ entry.title }}</h3>
    <p class="message-help">{{ entry.description }}</p>
    <p v-if="mutedLocal[entry.category].length === 0" class="message-empty">
      No muted senders in this category.
    </p>
    <ul v-else class="message-detail-list">
      <li
        v-for="mutedEntry in mutedLocal[entry.category]"
        :key="`${mutedEntry.authSub}-${mutedEntry.index}`"
        class="message-detail-card"
      >
        <span class="message-sender">{{ mutedEntry.label }}</span>
        <span v-if="mutedEntry.username"> @{{ mutedEntry.username }}</span>
        <form class="message-inline-form" @submit.prevent="removeFor(entry.category, mutedEntry)">
          <button
            type="submit"
            class="btn btn-outline"
            :disabled="pendingRemove === entry.category"
          >
            {{ pendingRemove === entry.category ? "Unmuting..." : "Unmute" }}
          </button>
        </form>
      </li>
    </ul>
    <p v-if="props.candidates[entry.category].length === 0" class="message-help">
      No visible senders are available to mute in this category yet.
    </p>
    <form v-else class="message-inline-form" @submit.prevent="addFor(entry.category)">
      <div class="form-group">
        <label :for="`add-mute-${entry.category}`">Mute a sender</label>
        <select :id="`add-mute-${entry.category}`" v-model="selections[entry.category]">
          <option
            v-for="candidate in props.candidates[entry.category]"
            :key="candidate.index"
            :value="String(candidate.index)"
          >
            {{ candidate.label }}{{ candidate.username ? ` (@${candidate.username})` : "" }}
          </option>
        </select>
      </div>
      <button type="submit" class="btn btn-outline" :disabled="pendingAdd === entry.category">
        {{ pendingAdd === entry.category ? "Muting..." : "Mute sender" }}
      </button>
    </form>
    <p class="message-status" aria-live="polite">{{ muteStatus(entry.category) }}</p>
  </section>
</template>
