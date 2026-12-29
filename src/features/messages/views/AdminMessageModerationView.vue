<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import { formatModerationBlockList } from "@/lib/message-moderation";
import { useAuthStore } from "@/features/auth/store";
import ModerationBlockWordsForm from "../admin-components/ModerationBlockWordsForm.vue";
import MessageModerationControls from "../admin-components/MessageModerationControls.vue";
import RevokeModerationWarningForm from "../admin-components/RevokeModerationWarningForm.vue";
import { adminErrorMessage, fetchAdminModerationPage } from "../admin-api";
import {
  INVALID_PAGE_LINK_MESSAGE,
  directoryStateEntries,
  formatUtcTimestamp,
  hasModerationDirectoryControls,
  moderationDirectoryHref,
  moderationIdentityView,
  parseModerationDirectoryParams,
  parseOpaqueCursor,
  parseUserLookupParam,
  type AdminModerationPageData,
} from "../admin-types";

const BASE_PATH = "/admin/messages/moderation";
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const ROUTE_KEYS = [
  "q",
  "banStatus",
  "warningStatus",
  "minWarnings",
  "sort",
  "dir",
  "page",
  "user",
  "cursor",
] as const;

function queryValue(value: unknown): string | string[] | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item : ""));
  }
  return undefined;
}

const queryRecord = computed<Record<string, string | string[] | undefined>>(() => {
  const record: Record<string, string | string[] | undefined> = {};
  for (const key of ROUTE_KEYS) {
    const value = queryValue(route.query[key]);
    if (value !== undefined) record[key] = value;
  }
  return record;
});

const directoryParams = computed(() => parseModerationDirectoryParams(queryRecord.value));
const cursorParsed = computed(() => parseOpaqueCursor(queryRecord.value.cursor));
const userLookup = computed(() => parseUserLookupParam(queryRecord.value.user));

const filterDraft = reactive({
  q: "",
  banStatus: "any",
  warningStatus: "any",
  minWarnings: "",
  sort: "last_warning",
  direction: "desc",
});
const userDraft = ref("");

const data = shallowRef<AdminModerationPageData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;

function syncDrafts(): void {
  const params = directoryParams.value;
  filterDraft.q = params.q;
  filterDraft.banStatus = params.banStatus;
  filterDraft.warningStatus = params.warningStatus;
  filterDraft.minWarnings = params.minWarnings === 0 ? "" : String(params.minWarnings);
  filterDraft.sort = params.sort;
  filterDraft.direction = params.direction;
  userDraft.value = userLookup.value ?? "";
}

async function load(showLoading = true): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  if (showLoading) loading.value = true;
  error.value = null;
  const parsedCursor = cursorParsed.value.valid ? cursorParsed.value.cursor : undefined;
  const user = userLookup.value;
  try {
    const result = await fetchAdminModerationPage(
      {
        params: directoryParams.value,
        ...(parsedCursor === undefined ? {} : { cursor: parsedCursor }),
        ...(user === undefined ? {} : { user }),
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
  () => ROUTE_KEYS.map((key) => route.query[key]),
  () => {
    syncDrafts();
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});

const viewerSub = computed(() => data.value?.viewerSub ?? auth.user?.sub ?? null);
const userDetail = computed(() => data.value?.userDetail ?? null);
const isSelf = computed(
  () =>
    userDetail.value !== null &&
    viewerSub.value !== null &&
    viewerSub.value === userDetail.value.authSub,
);

const effectiveEventsError = computed(() => {
  if (!cursorParsed.value.valid) return INVALID_PAGE_LINK_MESSAGE;
  return data.value?.eventsError ?? null;
});
const effectiveEvents = computed(() =>
  cursorParsed.value.valid ? (data.value?.events ?? null) : null,
);

const directoryRows = computed(() => {
  const directory = data.value?.directory;
  if (!directory) return [];
  return directory.page.users.map((user) => ({
    user,
    identity: moderationIdentityView(directory.identities.get(user.authSub), user.authSub),
  }));
});

const directoryFrom = computed(() => {
  const directory = data.value?.directory;
  if (!directory || directory.page.total === 0) return 0;
  return directory.page.offset + 1;
});
const directoryTo = computed(() => {
  const directory = data.value?.directory;
  if (!directory) return 0;
  return directory.page.offset + directory.page.users.length;
});

const directoryPreviousHref = computed(() => {
  const directory = data.value?.directory;
  if (!directory || directory.effectivePage <= 1) return null;
  return moderationDirectoryHref(BASE_PATH, directoryParams.value, {
    page: directory.effectivePage - 1,
  });
});
const directoryNextHref = computed(() => {
  const directory = data.value?.directory;
  if (!directory || directory.effectivePage >= directory.totalPages) return null;
  return moderationDirectoryHref(BASE_PATH, directoryParams.value, {
    page: directory.effectivePage + 1,
  });
});

const eventsNextHref = computed(() => {
  const events = effectiveEvents.value;
  const cursor = events?.nextCursor;
  if (cursor === undefined) return null;
  return moderationDirectoryHref(BASE_PATH, directoryParams.value, {
    preservePage: true,
    cursor,
    ...(userLookup.value === undefined ? {} : { user: userLookup.value }),
  });
});
const eventsStartOverHref = computed(() =>
  moderationDirectoryHref(BASE_PATH, directoryParams.value, {
    preservePage: true,
    ...(userLookup.value === undefined ? {} : { user: userLookup.value }),
  }),
);

function viewUserHref(sub: string): string {
  return moderationDirectoryHref(BASE_PATH, directoryParams.value, {
    preservePage: true,
    user: sub,
  });
}

function applyFilters(): void {
  const parsed = parseModerationDirectoryParams({
    q: filterDraft.q,
    banStatus: filterDraft.banStatus,
    warningStatus: filterDraft.warningStatus,
    minWarnings: String(filterDraft.minWarnings ?? ""),
    sort: filterDraft.sort,
    dir: filterDraft.direction,
  });
  const query: Record<string, string> = {};
  for (const [key, value] of directoryStateEntries(parsed)) query[key] = value;
  void router.push({ path: BASE_PATH, query });
}

function submitUserLookup(): void {
  const query: Record<string, string> = {};
  for (const [key, value] of directoryStateEntries(directoryParams.value)) {
    query[key] = value;
  }
  if (directoryParams.value.page > 1) query.page = String(directoryParams.value.page);
  const lookup = parseUserLookupParam(userDraft.value);
  if (lookup !== undefined) query.user = lookup;
  void router.push({ path: BASE_PATH, query });
}

function onChanged(): void {
  void load(false);
}

function warningStateLabel(warning: { revokedAt?: number; acknowledgedAt?: number }): string {
  if (warning.revokedAt !== undefined) return `Revoked ${formatUtcTimestamp(warning.revokedAt)}`;
  if (warning.acknowledgedAt !== undefined) {
    return `Acknowledged ${formatUtcTimestamp(warning.acknowledgedAt)}`;
  }
  return "Active";
}
</script>

<template>
  <PageHeader
    title="Message Moderation"
    description="Blocked words, moderation user directory, warnings, messaging bans, and audit history."
  />
  <div class="message-admin">
    <p class="message-back">
      <RouterLink to="/admin/messages">← Back to message administration</RouterLink>
    </p>
    <p class="message-back">
      <RouterLink to="/admin/users">Manage users and messaging restrictions →</RouterLink>
    </p>

    <p v-if="loading" class="message-loading" role="status">Loading moderation controls…</p>
    <p v-else-if="error" class="message-error" role="alert">{{ error }}</p>
    <template v-else-if="data">
      <section class="message-section" aria-labelledby="moderation-block-words-heading">
        <h2 id="moderation-block-words-heading">Blocked words</h2>
        <p class="message-help">
          App-readable (plaintext and managed) messages and display names that match a blocked word
          are rejected with nothing persisted or delivered, and no warning or ban is created.
          End-to-end encrypted messages are not scanned. The message service owns normalization and
          literal matching; saving replaces the whole block list with revision checking.
        </p>
        <p v-if="data.lexiconError" class="message-error" role="alert">
          {{ data.lexiconError }}
        </p>
        <template v-else-if="data.lexicon">
          <p class="message-help">
            Revision {{ data.lexicon.revision }} ·
            {{
              data.lexicon.updatedAt > 0
                ? `updated ${formatUtcTimestamp(data.lexicon.updatedAt)}`
                : "not yet updated"
            }}
            · {{ data.lexicon.terms.length }} blocked word{{
              data.lexicon.terms.length === 1 ? "" : "s"
            }}
          </p>
          <ModerationBlockWordsForm
            :key="data.lexicon.revision"
            :revision="data.lexicon.revision"
            :terms="formatModerationBlockList(data.lexicon.terms)"
            @saved="onChanged"
          />
        </template>
      </section>

      <section class="message-section" aria-labelledby="moderation-directory-heading">
        <h2 id="moderation-directory-heading">Moderation user directory</h2>
        <p class="message-help">
          Users with at least one non-revoked warning or an active messaging ban. Search matches
          auth usernames and display names; filters and sort apply before pagination.
        </p>
        <form class="message-form moderation-filters" @submit.prevent="applyFilters">
          <div class="moderation-filter-grid">
            <div class="form-group">
              <label for="moderation-directory-q">Search users</label>
              <input
                id="moderation-directory-q"
                v-model="filterDraft.q"
                name="q"
                type="text"
                autocomplete="off"
              />
            </div>
            <div class="form-group">
              <label for="moderation-directory-ban-status">Messaging ban</label>
              <select
                id="moderation-directory-ban-status"
                v-model="filterDraft.banStatus"
                name="banStatus"
              >
                <option value="any">Any</option>
                <option value="active">Active ban</option>
                <option value="none">No active ban</option>
              </select>
            </div>
            <div class="form-group">
              <label for="moderation-directory-warning-status">Warning state</label>
              <select
                id="moderation-directory-warning-status"
                v-model="filterDraft.warningStatus"
                name="warningStatus"
              >
                <option value="any">Any</option>
                <option value="active">Active (unacknowledged)</option>
                <option value="none">No active warning</option>
              </select>
            </div>
            <div class="form-group">
              <label for="moderation-directory-min-warnings">Minimum total warnings</label>
              <input
                id="moderation-directory-min-warnings"
                v-model="filterDraft.minWarnings"
                name="minWarnings"
                type="number"
                min="0"
                max="1000000"
                step="1"
              />
            </div>
            <div class="form-group">
              <label for="moderation-directory-sort">Sort by</label>
              <select id="moderation-directory-sort" v-model="filterDraft.sort" name="sort">
                <option value="last_warning">Last warning</option>
                <option value="total_warnings">Total warnings</option>
                <option value="unacknowledged_warnings">Unacknowledged warnings</option>
                <option value="last_ban">Last ban</option>
                <option value="ban_expiry">Active ban expiry</option>
              </select>
            </div>
            <div class="form-group">
              <label for="moderation-directory-dir">Direction</label>
              <select id="moderation-directory-dir" v-model="filterDraft.direction" name="dir">
                <option value="desc">Descending</option>
                <option value="asc">Ascending</option>
              </select>
            </div>
          </div>
          <div class="moderation-filter-actions">
            <button type="submit" class="btn btn-primary">Apply filters</button>
            <RouterLink v-if="hasModerationDirectoryControls(directoryParams)" :to="BASE_PATH">
              Clear
            </RouterLink>
          </div>
        </form>

        <p v-if="data.directoryError" class="message-error" role="alert">
          {{ data.directoryError }}
        </p>
        <template v-else-if="data.directory">
          <p v-if="data.directory.searchTruncated" class="message-help" role="status">
            Your search matched more than {{ data.directory.searchLimit }} accounts. Only the first
            {{ data.directory.searchLimit }} matches are included; refine the search to see
            additional users.
          </p>
          <p v-if="data.directory.page.users.length === 0" class="message-empty">
            No moderated users match these filters.
          </p>
          <div v-else class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Username</th>
                  <th>Name</th>
                  <th>Total warnings</th>
                  <th>Unacknowledged</th>
                  <th>Last warning</th>
                  <th>Active ban</th>
                  <th>Last ban</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in directoryRows" :key="row.user.authSub">
                  <td data-label="Username">
                    <code v-if="row.identity.fallback">{{ row.user.authSub }}</code>
                    <template v-else>{{ row.identity.username }}</template>
                  </td>
                  <td data-label="Name">{{ row.identity.name }}</td>
                  <td data-label="Total warnings">{{ row.user.totalWarnings }}</td>
                  <td data-label="Unacknowledged">{{ row.user.unacknowledgedWarnings }}</td>
                  <td data-label="Last warning">
                    {{
                      row.user.lastWarningAt === null
                        ? "—"
                        : formatUtcTimestamp(row.user.lastWarningAt)
                    }}
                  </td>
                  <td data-label="Active ban">
                    <template v-if="row.user.activeBan">
                      <div>Until {{ formatUtcTimestamp(row.user.activeBan.bannedUntil) }}</div>
                      <div class="message-help">Issued by {{ row.user.activeBan.issuedBy }}</div>
                      <div v-if="row.user.activeBan.reason" class="message-help">
                        Reason: {{ row.user.activeBan.reason }}
                      </div>
                    </template>
                    <template v-else>None</template>
                  </td>
                  <td data-label="Last ban">
                    {{
                      row.user.lastBannedAt === null
                        ? "—"
                        : formatUtcTimestamp(row.user.lastBannedAt)
                    }}
                  </td>
                  <td data-label="Action">
                    <RouterLink class="btn btn-outline" :to="viewUserHref(row.user.authSub)">
                      View / manage
                    </RouterLink>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <nav class="message-pagination" aria-label="Moderation directory pagination">
            <RouterLink v-if="directoryPreviousHref" :to="directoryPreviousHref">
              Previous
            </RouterLink>
            <span v-else aria-disabled="true">Previous</span>
            <span>
              Page {{ data.directory.effectivePage }} of {{ data.directory.totalPages }} · Showing
              {{ directoryFrom }}–{{ directoryTo }} of {{ data.directory.page.total }} users
            </span>
            <RouterLink v-if="directoryNextHref" :to="directoryNextHref">Next</RouterLink>
            <span v-else aria-disabled="true">Next</span>
          </nav>
        </template>
      </section>

      <section class="message-section" aria-labelledby="moderation-user-heading">
        <h2 id="moderation-user-heading">User moderation detail</h2>
        <form class="message-form moderation-user-form" @submit.prevent="submitUserLookup">
          <div class="form-group">
            <label for="moderation-user-sub">User auth sub</label>
            <input
              id="moderation-user-sub"
              v-model="userDraft"
              name="user"
              type="text"
              maxlength="128"
              autocomplete="off"
            />
            <p class="message-help">
              Look up a user's warning history and issue or manage messaging warnings and bans.
            </p>
          </div>
          <button type="submit" class="btn btn-outline">View user</button>
        </form>
        <p v-if="data.userError" class="message-error" role="alert">{{ data.userError }}</p>
        <div v-else-if="userDetail" class="message-moderation-detail">
          <h3>User <code>{{ userDetail.authSub }}</code></h3>
          <p class="message-help">
            {{
              userDetail.activeBan
                ? `Messaging banned until ${formatUtcTimestamp(userDetail.activeBan.bannedUntil)} (issued by ${userDetail.activeBan.issuedBy}).`
                : "No active messaging ban."
            }}
            Warnings: {{ userDetail.warningSummary.active }} active,
            {{ userDetail.warningSummary.acknowledged }} acknowledged,
            {{ userDetail.warningSummary.revoked }} revoked,
            {{ userDetail.warningSummary.total }} total.
          </p>
          <MessageModerationControls
            :sub="userDetail.authSub"
            :username="userDetail.authSub"
            :active-ban="userDetail.activeBan"
            :unacknowledged-warnings="userDetail.warningSummary.active"
            :total-warnings="userDetail.warningSummary.total"
            :is-self="isSelf"
            @changed="onChanged"
          />
          <p v-if="userDetail.warnings.length === 0" class="message-empty">
            No warnings recorded for this user.
          </p>
          <div v-else class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Reason</th>
                  <th>Issued by</th>
                  <th>Created</th>
                  <th>State</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="warning in userDetail.warnings" :key="warning.id">
                  <td data-label="Reason">{{ warning.reason }}</td>
                  <td data-label="Issued by">{{ warning.issuedBy }}</td>
                  <td data-label="Created">{{ formatUtcTimestamp(warning.createdAt) }}</td>
                  <td data-label="State">{{ warningStateLabel(warning) }}</td>
                  <td data-label="Action">
                    <RevokeModerationWarningForm
                      v-if="warning.revokedAt === undefined && warning.acknowledgedAt === undefined"
                      :sub="userDetail.authSub"
                      :warning-id="warning.id"
                      @revoked="onChanged"
                    />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section class="message-section" aria-labelledby="moderation-events-heading">
        <h2 id="moderation-events-heading">Recent moderation audit events</h2>
        <p v-if="effectiveEventsError" class="message-error" role="alert">
          {{ effectiveEventsError }}
        </p>
        <template v-else-if="effectiveEvents">
          <p v-if="effectiveEvents.events.length === 0" class="message-empty">
            No moderation events recorded yet.
          </p>
          <div v-else class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Seq</th>
                  <th>When</th>
                  <th>Kind</th>
                  <th>Actor</th>
                  <th>User</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="event in effectiveEvents.events" :key="event.seq">
                  <td data-label="Seq">{{ event.seq }}</td>
                  <td data-label="When">{{ formatUtcTimestamp(event.createdAt) }}</td>
                  <td data-label="Kind">{{ event.kind }}</td>
                  <td data-label="Actor">{{ event.actor }}</td>
                  <td data-label="User">
                    <code v-if="event.authSub">{{ event.authSub }}</code>
                    <template v-else>—</template>
                  </td>
                  <td data-label="Detail">{{ event.detail ?? "—" }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <nav
            v-if="eventsNextHref || (cursorParsed.valid && cursorParsed.cursor !== undefined)"
            class="message-pagination"
            aria-label="Audit event pagination"
          >
            <RouterLink
              v-if="cursorParsed.valid && cursorParsed.cursor !== undefined"
              :to="eventsStartOverHref"
            >
              Start over
            </RouterLink>
            <RouterLink v-if="eventsNextHref" :to="eventsNextHref">Next events</RouterLink>
          </nav>
        </template>
      </section>
    </template>
  </div>
</template>

<style scoped>
.moderation-filters {
  margin-bottom: 1rem;
}
.moderation-filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  gap: 0.75rem;
}
.moderation-filter-actions {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}
.moderation-filters select {
  width: 100%;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: 0.875rem;
}
.moderation-filters select:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
.moderation-user-form {
  max-width: 32rem;
}
</style>
