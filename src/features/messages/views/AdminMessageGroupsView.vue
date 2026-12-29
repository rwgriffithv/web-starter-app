<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import { adminErrorMessage, fetchAdminGroupsPage, type AdminGroupsPageData } from "../admin-api";
import {
  INVALID_PAGE_LINK_MESSAGE,
  MESSAGE_NOT_CONFIGURED_MESSAGE,
  parseOpaqueCursor,
  queryHref,
  toAdminFanoutJobView,
  toAdminGroupView,
} from "../admin-types";

const BASE_PATH = "/admin/messages/groups";
const route = useRoute();

function singleQuery(value: unknown): string | string[] | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item : ""));
  }
  return undefined;
}

const cursorRaw = computed(() => singleQuery(route.query.cursor));
const fanoutCursorRaw = computed(() => singleQuery(route.query.fanoutCursor));
const cursorParsed = computed(() => parseOpaqueCursor(cursorRaw.value));
const fanoutCursorParsed = computed(() => parseOpaqueCursor(fanoutCursorRaw.value));
const invalidCursor = computed(() => !cursorParsed.value.valid || !fanoutCursorParsed.value.valid);
const groupsCursor = computed(() =>
  cursorParsed.value.valid ? cursorParsed.value.cursor : undefined,
);
const fanoutCursor = computed(() =>
  fanoutCursorParsed.value.valid ? fanoutCursorParsed.value.cursor : undefined,
);

const data = shallowRef<AdminGroupsPageData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;

const groupRows = computed(() => {
  const page = data.value;
  if (!page) return [];
  return (page.groups?.groups ?? []).map((group) => toAdminGroupView(group, page.catalog));
});

const fanoutRows = computed(() =>
  (data.value?.fanout?.jobs ?? []).map((job) => toAdminFanoutJobView(job)),
);

const groupsNextHref = computed(() => {
  const next = data.value?.groups?.nextCursor;
  if (next === undefined) return null;
  return queryHref(BASE_PATH, [
    ["cursor", next],
    ["fanoutCursor", fanoutCursor.value],
  ]);
});

const fanoutNextHref = computed(() => {
  const next = data.value?.fanout?.nextCursor;
  if (next === undefined) return null;
  return queryHref(BASE_PATH, [
    ["cursor", groupsCursor.value],
    ["fanoutCursor", next],
  ]);
});

const hasCursorQuery = computed(
  () =>
    (typeof cursorRaw.value === "string" && cursorRaw.value !== "") ||
    (typeof fanoutCursorRaw.value === "string" && fanoutCursorRaw.value !== ""),
);

async function load(showLoading = true): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  if (showLoading) loading.value = true;
  error.value = null;
  try {
    const result = await fetchAdminGroupsPage(
      {
        ...(groupsCursor.value === undefined ? {} : { cursor: groupsCursor.value }),
        ...(fanoutCursor.value === undefined ? {} : { fanoutCursor: fanoutCursor.value }),
      },
      current.signal,
    );
    if (current.signal.aborted) return;
    data.value = result;
  } catch (caught) {
    if (current.signal.aborted) return;
    error.value = adminErrorMessage(caught, "admin");
    if (showLoading) data.value = null;
  } finally {
    if (controller === current) {
      loading.value = false;
      controller = null;
    }
  }
}

watch(
  () => [cursorRaw.value, fanoutCursorRaw.value] as const,
  () => {
    void load();
  },
  { immediate: true },
);

onMounted(() => {
  // Initial load is triggered by the immediate query watcher.
});

onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});
</script>

<template>
  <PageHeader
    title="Message Groups"
    description="Read-only all-group view including direct and deleted groups, and failed fan-out discovery."
  />
  <div class="message-admin">
    <p class="message-back">
      <RouterLink to="/admin/messages">← Back to message settings</RouterLink>
    </p>

    <p v-if="loading" class="message-loading" role="status">Loading message groups…</p>
    <p v-else-if="error" class="message-error" role="alert">{{ error }}</p>
    <template v-else-if="data">
      <p class="message-meta-line">
        Label catalog entries: {{ data.catalog.groups.length }} group labels,
        {{ data.catalog.threads.length }} thread labels · non-admin member cap
        {{ data.nonAdminCap }}
      </p>
      <p class="message-notice">
        Admin reads are read-only. Group management is owner-only; failed fan-out retries are
        sender-only from the sender's own outbox.
      </p>

      <p v-if="!data.configured" class="message-error">{{ MESSAGE_NOT_CONFIGURED_MESSAGE }}</p>
      <div v-else-if="invalidCursor">
        <p class="message-error">{{ INVALID_PAGE_LINK_MESSAGE }}</p>
        <RouterLink :to="BASE_PATH">Start over</RouterLink>
      </div>
      <template v-else>
        <section class="message-section" aria-labelledby="admin-groups-heading">
          <h2 id="admin-groups-heading">Groups</h2>
          <p v-if="data.groupsError" class="message-error">{{ data.groupsError }}</p>
          <p v-else-if="groupRows.length === 0" class="message-empty">No groups.</p>
          <ul v-else class="message-list">
            <li v-for="group in groupRows" :key="group.id" class="message-card">
              <RouterLink
                :to="`/messages/${encodeURIComponent(group.id)}`"
                class="message-card-link"
              >
                <span class="message-meta">
                  <span class="message-sender">{{ group.displayName }}</span>
                  <span class="badge badge-guest">{{ group.protectionLabel }}</span>
                  <span v-if="group.deleted" class="badge badge-guest">Deleted</span>
                </span>
                <span class="message-meta-line">
                  {{ group.label }} · {{ group.postPolicyLabel }} · {{ group.memberVisibilityLabel
                  }}<template v-if="group.memberCount !== undefined">
                    · {{ group.memberCount }} members</template
                  >
                  · limit {{ group.memberLimit
                  }}<template v-if="group.deletedAtLabel">
                    · deleted {{ group.deletedAtLabel }}</template
                  >
                </span>
              </RouterLink>
            </li>
          </ul>
          <nav v-if="groupsNextHref" class="message-pagination" aria-label="Group pagination">
            <RouterLink :to="groupsNextHref">More groups</RouterLink>
          </nav>
        </section>

        <section class="message-section" aria-labelledby="failed-fanout-heading">
          <h2 id="failed-fanout-heading">Failed fan-out jobs (read-only)</h2>
          <p class="message-help">
            Failed fan-out metadata only. Only the original sender can retry their own failed
            fan-out from their outbox; admin discovery has no retry control.
          </p>
          <p v-if="data.fanoutError" class="message-error">{{ data.fanoutError }}</p>
          <p v-else-if="fanoutRows.length === 0" class="message-empty">No failed fan-out jobs.</p>
          <ul v-else class="message-detail-list">
            <li v-for="job in fanoutRows" :key="job.messageId" class="message-detail-card">
              <dl class="message-meta-list">
                <dt>Message</dt>
                <dd>Message metadata retained; sender outbox owns retry.</dd>
                <dt>Audience</dt>
                <dd>{{ job.audienceKindLabel }}</dd>
                <template v-if="job.groupId">
                  <dt>Group</dt>
                  <dd>
                    <RouterLink :to="`/messages/${encodeURIComponent(job.groupId)}`">
                      View group
                    </RouterLink>
                  </dd>
                </template>
                <dt>State</dt>
                <dd>{{ job.stateLabel }}</dd>
                <dt>Target count</dt>
                <dd>{{ job.targetCount }}</dd>
                <dt>Delivered count</dt>
                <dd>{{ job.deliveredCount }}</dd>
                <dt>Attempts</dt>
                <dd>{{ job.attempts }}</dd>
                <template v-if="job.membershipVersion !== undefined">
                  <dt>Membership version</dt>
                  <dd>{{ job.membershipVersion }}</dd>
                </template>
                <template v-if="job.lastError">
                  <dt>Last error</dt>
                  <dd>{{ job.lastError }}</dd>
                </template>
                <template v-if="job.failedAtLabel">
                  <dt>Failed at</dt>
                  <dd>{{ job.failedAtLabel }}</dd>
                </template>
                <dt>Created</dt>
                <dd>{{ job.createdAtLabel }}</dd>
                <dt>Updated</dt>
                <dd>{{ job.updatedAtLabel }}</dd>
              </dl>
            </li>
          </ul>
          <nav
            v-if="fanoutNextHref"
            class="message-pagination"
            aria-label="Failed fan-out pagination"
          >
            <RouterLink :to="fanoutNextHref">More failed jobs</RouterLink>
          </nav>
        </section>

        <p v-if="hasCursorQuery" class="message-pagination">
          <RouterLink :to="BASE_PATH">Start over</RouterLink>
        </p>
      </template>
    </template>
  </div>
</template>
