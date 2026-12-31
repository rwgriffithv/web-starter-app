# BFF API parity inventory

This document is the current-shape route contract between the Vue SPA and the
Go `server/`. Every browser page/layout read and action maps to a route owned
by `server/internal/http`.

## Conventions

- All `/api/*` responses carry `Cache-Control: no-store`.
- Non-envelope routes (marked _preserved_) keep their documented response
  shapes: `GET /api/auth/session`, `GET /api/health`,
  `GET /api/media/background-status`, `POST /api/speech/capability`, and
  `POST /api/admin/media/{upload,upload-capability,finalize,derivative-status}`.
  Protected/admin routes return `503 auth_unavailable` when the auth service or
  role store cannot be resolved; authenticated non-admins receive
  `403 forbidden`. Media upload and library pages include required
  `uploadTimeoutMs`.
- All action-derived routes use the standard envelope:
  `{ "success": true, "data": ... }` or `{ "success": false, "error": "..." }`.
- Read-like actions are `GET` endpoints; every browser mutation runs the
  same-origin `Origin` check (missing `Origin` allowed) and resolves identity
  only from the session cookie. Admin endpoints require the app role `admin`.
- Request bodies use the route's current field names; response `data` carries
  the page or action payload unless a non-envelope route documents otherwise.

## Auth, site, verification

| Operation                          | Route                               | Notes                                                                              |
| ---------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------- |
| `login` action                     | `POST /api/auth/login`              | Sets `__Host-app_session`; returns `{redirect}`                                    |
| `logout` action                    | `POST /api/auth/logout`             | Revokes session, clears cookie                                                     |
| `confirmVerification` action       | `POST /api/auth/verify`             | Body `{token}`                                                                     |
| session probe route                | `GET /api/auth/session` _preserved_ | `{authenticated, username?, isAdmin?}`; auth outage returns `503 auth_unavailable` |
| unavailable page route             | `/auth-unavailable?redirect=`       | SPA retry view during auth outage                                                  |
| viewer identity read               | `GET /api/auth/me`                  | `{user: AppUser \| null}`                                                          |
| root layout + admin settings reads | `GET /api/site/config`              | siteName, description, speech config flags                                         |
| home page read                     | `GET /api/site/backgrounds`         | `{home: {mediaId, manifest} \| null}`                                              |
| speech demo page read              | `GET /api/site/speech`              | active profile + enabled phrase profiles (signed in)                               |
| admin layout read                  | `GET /api/admin/backgrounds`        | `{admin: {mediaId, manifest, capability?} \| null}`                                |

## Admin: users, sessions, auth, settings

| Operation                      | Route                                                |
| ------------------------------ | ---------------------------------------------------- |
| admin dashboard page read      | `GET /api/admin/dashboard`                           |
| admin auth page read           | `GET /api/admin/auth/settings`                       |
| `saveAuthSettings`             | `PATCH /api/admin/auth/settings`                     |
| admin users page read          | `GET /api/admin/users?page=&q=`                      |
| deleted users page read        | `GET /api/admin/users/deleted?page=`                 |
| user sessions page read        | `GET /api/admin/users/{sub}/sessions?page=`          |
| `createUserAction`             | `POST /api/admin/users`                              |
| `deleteUserAction`             | `DELETE /api/admin/users/{sub}`                      |
| `purgeUserAction`              | `POST /api/admin/users/{sub}/purge`                  |
| `banUserAction`                | `POST /api/admin/users/{sub}/ban`                    |
| `unbanUserAction`              | `POST /api/admin/users/{sub}/unban`                  |
| `createVerificationLinkAction` | `POST /api/admin/users/{sub}/verification-link`      |
| `warnUserFromMessagingAction`  | `POST /api/admin/users/{sub}/moderation/warnings`    |
| `banUserFromMessagingAction`   | `POST /api/admin/users/{sub}/moderation/ban`         |
| `unbanUserFromMessagingAction` | `POST /api/admin/users/{sub}/moderation/unban`       |
| admin sessions page read       | `GET /api/admin/sessions?page=`                      |
| `revokeSessionAction`          | `DELETE /api/admin/sessions/{sessionId}`             |
| `revokeOtherSessionsAction`    | `POST /api/admin/sessions/revoke-others`             |
| `revokeUserSessionAction`      | `DELETE /api/admin/users/{sub}/sessions/{sessionId}` |
| `revokeAllUserSessionsAction`  | `POST /api/admin/users/{sub}/sessions/revoke-all`    |
| admin settings page read       | `GET /api/admin/settings`                            |
| `updateSiteName`               | `PATCH /api/admin/settings`                          |

## Admin: speech

| Operation                                 | Route                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| admin speech page read                    | `GET /api/admin/speech`                                                            |
| `saveSpeechSettings`                      | `PATCH /api/admin/speech/settings`                                                 |
| `setActiveSpeechProfile`                  | `PUT /api/admin/speech/active-profile`                                             |
| `saveOrDeleteSpeechProfile`               | `PUT /api/admin/speech/profiles/{id}` and `DELETE /api/admin/speech/profiles/{id}` |
| `POST /api/speech/capability` _preserved_ | existing browser capability contract                                               |

## Admin: media

| Operation                          | Route                                                                                                                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| admin media page read              | `GET /api/admin/media`                                                                                                                                                                |
| `saveMediaSettings`                | `PATCH /api/admin/media/settings`                                                                                                                                                     |
| `clearBackground`                  | `POST /api/admin/media/backgrounds/clear`                                                                                                                                             |
| admin library page read            | `GET /api/admin/media/library?visibility=&q=&tag=&offset=&kinds=` (repeatable `kinds`; fixed page size 24)                                                                            |
| asset detail page read             | `GET /api/admin/media/asset/{id}`                                                                                                                                                     |
| `deleteLibraryItemAction`          | `DELETE /api/admin/media/library/items/{assetId}`                                                                                                                                     |
| `setLibraryItemTagsAction`         | `PUT /api/admin/media/library/items/{assetId}/tags`                                                                                                                                   |
| `listLibraryTagsAction`            | `GET /api/admin/media/library/tags?q=&limit=&offset=`                                                                                                                                 |
| `createLibraryTagAction`           | `POST /api/admin/media/library/tags`                                                                                                                                                  |
| `renameLibraryTagAction`           | `PATCH /api/admin/media/library/tags/{tagId}`                                                                                                                                         |
| `deleteLibraryTagAction`           | `DELETE /api/admin/media/library/tags/{tagId}`                                                                                                                                        |
| `browseMediaPickerAction`          | `GET /api/admin/media/picker?target=&visibility=&q=&tag=&offset=&limit=&kinds=` (admin `visibility=all\|public\|private`; home public-only; repeatable `kinds`; default page size 12) |
| `listMediaPickerTagsAction`        | `GET /api/admin/media/picker/tags?q=&limit=&offset=`                                                                                                                                  |
| `selectMediaPickerAction`          | `POST /api/admin/media/picker/select`                                                                                                                                                 |
| `reconcileMediaPickerUploadAction` | `POST /api/admin/media/picker/reconcile`                                                                                                                                              |
| background upload route            | `POST /api/admin/media/upload?target=&filename=` _preserved_                                                                                                                          |
| upload capability route            | `POST /api/admin/media/upload-capability` _preserved_                                                                                                                                 |
| finalize route                     | `POST /api/admin/media/finalize` _preserved_                                                                                                                                          |
| derivative status route            | `POST /api/admin/media/derivative-status` _preserved_                                                                                                                                 |
| public background status           | `GET /api/media/background-status?assetId=` _preserved_                                                                                                                               |

Library capability uploads use the media service's first-party chunk routes
under `/media/uploads` directly with `Authorization: Upload <capability>` and
WebCrypto SHA-256 chunk hashes; background uploads still use
`POST /api/admin/media/upload`, whose Go handler streams through the same
chunk protocol as the service principal with an `Idempotency-Key`.

`POST /api/admin/media/library/tags` is an idempotent get-or-create by
normalized name: a new definition or the existing canonical tag is returned.
`PUT /api/admin/media/library/items/{assetId}/tags` requires a JSON object with
`tagIds` only (an array of strings; `[]` clears tags). `POST
/api/admin/media/finalize` accepts optional `tagIds` for the new library
reference, and `POST /api/admin/media/picker/reconcile` accepts the same
`tagIds` snapshot; the BFF parses these with key-presence awareness (absent
means `[]`, present `null`/non-array/non-string is invalid) and forwards
non-null arrays. Picker finalize and selection keep app-owned target writes at
`tagIds: []`. The BFF leaves tag-name grammar, normalization, limits, and error
semantics to the [media server docs](../../web-deploy-env/docs/media-server.md).

`GET /api/admin/media/picker` defaults `target=admin` to all visibilities and
accepts exactly one lowercase `visibility=all|public|private`; `target=home`
remains public-only (absent or `visibility=public`; any other present,
repeated, empty, or invalid value is `400`). Admin `all`/absent omits the
upstream visibility filter. `POST /api/admin/media/picker/select` accepts a
public or private image/video asset for `target=admin` when the asset and live
`library:<assetId>` reference share asset ID, visibility, and kind; `target=home`
accepts public only. Selection rewrites only the target reference and never
changes asset visibility. `POST /api/admin/media/picker/reconcile` stays bound
to upload visibility only (`home` public, `admin` private), requiring target and
library references with matching asset, kind, visibility, and exact tag IDs.

## Admin: messages

| Operation                        | Route                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| admin messages page read         | `GET /api/admin/messages`                                                                                     |
| `saveMessageLabelCatalogAction`  | `PUT /api/admin/messages/label-catalog`                                                                       |
| `saveMessageSettingsAction`      | `PATCH /api/admin/messages/settings`                                                                          |
| `runMessageGcAction`             | `POST /api/admin/messages/gc` (async trigger, 202 `{run}`)                                                    |
| GC status read                   | `GET /api/admin/messages/gc` (`{run}` or `{run:null}`)                                                        |
| admin email jobs read            | `GET /api/admin/messages/email-jobs?state=&limit=&cursor=`                                                    |
| retry admin email job            | `POST /api/admin/messages/email-jobs/{id}/retry`                                                              |
| admin groups page read           | `GET /api/admin/messages/groups?cursor=&fanoutCursor=`                                                        |
| admin moderation page read       | `GET /api/admin/messages/moderation?q=&banStatus=&warningStatus=&minWarnings=&sort=&dir=&page=&cursor=&user=` |
| `saveModerationBlockWordsAction` | `PUT /api/admin/messages/moderation/block-words`                                                              |
| `revokeModerationWarningAction`  | `POST /api/admin/messages/moderation/warnings/revoke`                                                         |
| admin broadcast page read        | `GET /api/admin/messages/broadcast?broadcast=`                                                                |
| `startBroadcastAction`           | `POST /api/admin/messages/broadcast/start`                                                                    |
| `advanceBroadcastAction`         | `POST /api/admin/messages/broadcast/advance`                                                                  |
| `abandonBroadcastAction`         | `POST /api/admin/messages/broadcast/abandon`                                                                  |

## Messages (user)

| Operation                                | Route                                                  |
| ---------------------------------------- | ------------------------------------------------------ |
| messages layout read                     | `GET /api/messages/layout`                             |
| groups list page read                    | `GET /api/messages/groups?cursor=`                     |
| conversation detail page read            | `GET /api/messages/groups/{id}?cursor=`                |
| new conversation page read               | `GET /api/messages/new?type=group\|direct`             |
| inbox page read                          | `GET /api/messages/inbox?state=&cursor=`               |
| inbox detail page read                   | `GET /api/messages/inbox/{id}`                         |
| outbox page read                         | `GET /api/messages/outbox?cursor=`                     |
| outbox detail page read                  | `GET /api/messages/outbox/{id}?deliveriesCursor=`      |
| thread detail page read                  | `GET /api/messages/threads/{id}?cursor=&rootDelivery=` |
| settings page read                       | `GET /api/messages/settings`                           |
| confirm address page read                | `GET /api/messages/settings/confirm?token=`            |
| `createConversationAction`               | `POST /api/messages/groups`                            |
| `sendConversationMessageAction`          | `POST /api/messages/groups/{id}/messages`              |
| `updateConversationSettingsAction`       | `PATCH /api/messages/groups/{id}`                      |
| `deleteConversationAction`               | `DELETE /api/messages/groups/{id}`                     |
| `addConversationMembersAction`           | `POST /api/messages/groups/{id}/members`               |
| `removeConversationMembersAction`        | `DELETE /api/messages/groups/{id}/members`             |
| `setConversationMemberRoleAction`        | `PATCH /api/messages/groups/{id}/members/{sub}`        |
| `loadGroupWrapSetupContextAction` (read) | `GET /api/messages/groups/{id}/wrap-setup`             |
| `submitInitialGroupWrapsAction`          | `POST /api/messages/groups/{id}/wraps`                 |
| `submitWrapRepairsAction`                | `POST /api/messages/groups/{id}/wrap-repairs`          |
| `dismissModerationWarningAction`         | `POST /api/messages/moderation/warnings/{id}/dismiss`  |
| `setInboxStateAction`                    | `PATCH /api/messages/inbox/{id}`                       |
| `deleteInboxAction`                      | `DELETE /api/messages/inbox/{id}`                      |
| `sendDirectMessageAction`                | `POST /api/messages/direct`                            |
| `retryFanoutAction`                      | `POST /api/messages/outbox/{id}/retry`                 |
| `saveDisplayNameAction`                  | `PATCH /api/messages/settings/profile`                 |
| `saveAddressAction`                      | `PUT /api/messages/settings/address`                   |
| `removeAddressAction`                    | `DELETE /api/messages/settings/address`                |
| `confirmAddressAction`                   | `POST /api/messages/settings/address/confirm`          |
| `savePreferencesAction`                  | `PUT /api/messages/settings/preferences`               |
| `addMuteAction`                          | `POST /api/messages/settings/mutes`                    |
| `removeMuteAction`                       | `DELETE /api/messages/settings/mutes/{sub}`            |
| `registerCryptoIdentityAction`           | `POST /api/messages/crypto/identity`                   |
| `updateCryptoBackupAction`               | `PUT /api/messages/crypto/backup`                      |
| `resetCryptoIdentityAction`              | `POST /api/messages/crypto/identity/reset`             |
| `createThreadAction`                     | `POST /api/messages/threads`                           |
| `sendThreadReplyAction`                  | `POST /api/messages/threads/{id}/replies`              |
