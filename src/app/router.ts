import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";
import { sanitizeRedirect } from "@/features/auth/redirect";
import { useAuthStore } from "@/features/auth/store";
import NotFoundView from "@/components/ui/NotFoundView.vue";
import "../routes";

const routes: RouteRecordRaw[] = [
  {
    path: "/",
    name: "home",
    component: () => import("@/features/site/views/HomeView.vue"),
    meta: { title: "Home", layout: "site" },
  },
  {
    path: "/about",
    name: "about",
    component: () => import("@/features/site/views/AboutView.vue"),
    meta: { title: "About", layout: "site" },
  },
  {
    path: "/features",
    name: "features",
    component: () => import("@/features/site/views/FeaturesView.vue"),
    meta: { title: "Features", layout: "site" },
  },
  {
    path: "/features/speech",
    name: "speech",
    component: () => import("@/features/speech/views/SpeechDemoView.vue"),
    meta: { title: "Speech demo", layout: "site" },
  },
  {
    path: "/login",
    name: "login",
    component: () => import("@/features/auth/views/LoginView.vue"),
    meta: { title: "Sign In", layout: "site" },
  },
  {
    path: "/auth-unavailable",
    name: "auth-unavailable",
    component: () => import("@/features/auth/views/AuthUnavailableView.vue"),
    meta: { title: "Session unavailable", layout: "site", robotsNoIndex: true },
  },
  {
    path: "/verify",
    name: "verify",
    component: () => import("@/features/auth/views/VerifyView.vue"),
    meta: { title: "Verify your account", layout: "site", robotsNoIndex: true },
  },
  {
    path: "/admin",
    name: "admin",
    component: () => import("@/features/admin/views/AdminDashboardView.vue"),
    meta: { title: "Admin Dashboard", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/users",
    name: "admin-users",
    component: () => import("@/features/auth/views/AdminUsersView.vue"),
    meta: { title: "Users", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/users/deleted",
    name: "admin-users-deleted",
    component: () => import("@/features/auth/views/AdminUsersDeletedView.vue"),
    meta: { title: "Deleted accounts", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/users/:sub/sessions",
    name: "admin-user-sessions",
    component: () => import("@/features/auth/views/AdminUserSessionsView.vue"),
    meta: { title: "User sessions", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/sessions",
    name: "admin-sessions",
    component: () => import("@/features/auth/views/AdminSessionsView.vue"),
    meta: { title: "Sessions", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/auth",
    name: "admin-auth",
    component: () => import("@/features/auth/views/AdminAuthView.vue"),
    meta: { title: "Auth", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/media",
    name: "admin-media",
    component: () => import("@/features/media/views/AdminMediaView.vue"),
    meta: { title: "Media", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/media/library",
    name: "admin-media-library",
    component: () => import("@/features/media/views/AdminMediaLibraryView.vue"),
    meta: { title: "Library", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/media/asset/:id",
    name: "admin-media-asset",
    component: () => import("@/features/media/views/AdminMediaAssetView.vue"),
    meta: { title: "Media asset", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/speech",
    name: "admin-speech",
    component: () => import("@/features/speech/views/AdminSpeechView.vue"),
    meta: { title: "Speech", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/messages",
    name: "admin-messages",
    component: () => import("@/features/messages/views/AdminMessagesView.vue"),
    meta: { title: "Messages", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/messages/groups",
    name: "admin-message-groups",
    component: () => import("@/features/messages/views/AdminMessageGroupsView.vue"),
    meta: { title: "Message groups", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/messages/moderation",
    name: "admin-message-moderation",
    component: () => import("@/features/messages/views/AdminMessageModerationView.vue"),
    meta: { title: "Moderation", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/messages/broadcast",
    name: "admin-message-broadcast",
    component: () => import("@/features/messages/views/AdminMessageBroadcastView.vue"),
    meta: { title: "Broadcasts", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/admin/settings",
    name: "admin-settings",
    component: () => import("@/features/admin/views/AdminSettingsView.vue"),
    meta: { title: "Settings", requiresAdmin: true, layout: "admin", robotsNoIndex: true },
  },
  {
    path: "/messages",
    name: "messages",
    component: () => import("@/features/messages/views/MessagesView.vue"),
    meta: { title: "Messages", layout: "messages" },
  },
  {
    path: "/messages/conversations",
    redirect: "/messages",
  },
  {
    path: "/messages/new",
    name: "message-new",
    component: () => import("@/features/messages/views/NewMessageView.vue"),
    meta: { title: "New message", layout: "messages" },
  },
  {
    path: "/messages/inbox",
    name: "message-inbox",
    component: () => import("@/features/messages/views/InboxView.vue"),
    meta: { title: "Inbox", layout: "messages" },
  },
  {
    path: "/messages/inbox/:id",
    name: "message-inbox-detail",
    component: () => import("@/features/messages/views/InboxDetailView.vue"),
    meta: { title: "Inbox message", layout: "messages" },
  },
  {
    path: "/messages/outbox",
    name: "message-outbox",
    component: () => import("@/features/messages/views/OutboxView.vue"),
    meta: { title: "Outbox", layout: "messages" },
  },
  {
    path: "/messages/outbox/:id",
    name: "message-outbox-detail",
    component: () => import("@/features/messages/views/OutboxDetailView.vue"),
    meta: { title: "Outbox message", layout: "messages" },
  },
  {
    path: "/messages/threads/:id",
    name: "message-thread",
    component: () => import("@/features/messages/views/ThreadDetailView.vue"),
    meta: { title: "Thread", layout: "messages" },
  },
  {
    path: "/messages/settings",
    name: "message-settings",
    component: () => import("@/features/messages/views/MessageSettingsView.vue"),
    meta: { title: "Message Settings", layout: "messages" },
  },
  {
    path: "/messages/settings/confirm",
    name: "message-settings-confirm",
    component: () => import("@/features/messages/views/MessageSettingsConfirmView.vue"),
    meta: { title: "Confirm email address", layout: "messages" },
  },
  {
    path: "/messages/:id",
    name: "message-conversation",
    component: () => import("@/features/messages/views/ConversationDetailView.vue"),
    meta: { title: "Conversation", layout: "messages" },
  },
  {
    path: "/:pathMatch(.*)*",
    name: "not-found",
    component: NotFoundView,
    meta: { title: "Page not found", layout: "site" },
  },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  await auth.ensureLoaded();
  if (to.path === "/auth-unavailable") {
    if (!auth.unavailable) {
      return sanitizeRedirect(to.query.redirect);
    }
    return true;
  }
  if (to.meta.requiresAdmin) {
    if (auth.isAdmin) return true;
    if (auth.user) return { path: "/" };
    if (auth.unavailable) {
      return { name: "auth-unavailable", query: { redirect: to.fullPath } };
    }
    return { path: "/login", query: { redirect: to.fullPath } };
  }
  if (to.path === "/login" && auth.isAdmin) {
    return { path: "/admin" };
  }
  return true;
});

router.afterEach((to) => {
  const title = to.meta.title;
  document.title = title ? `${title} | WebStarter` : "WebStarter";
  let robots = document.querySelector('meta[name="robots"]');
  if (to.meta.robotsNoIndex) {
    if (!robots) {
      robots = document.createElement("meta");
      robots.setAttribute("name", "robots");
      document.head.appendChild(robots);
    }
    robots.setAttribute("content", "noindex, nofollow");
  } else if (robots) {
    robots.remove();
  }
});
