<script setup lang="ts">
import { ref } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { useSiteStore } from "@/features/site/store";

const auth = useAuthStore();
const site = useSiteStore();
const router = useRouter();
const signingOut = ref(false);

async function signOut(): Promise<void> {
  if (signingOut.value) return;
  signingOut.value = true;
  try {
    await auth.logout();
    await router.push("/");
  } catch {
    // Logout clears local identity even when the server request fails.
  } finally {
    signingOut.value = false;
  }
}

function onSignOut(): void {
  void signOut();
}
</script>

<template>
  <header class="site-header">
    <div class="container">
      <div class="brand">
        <RouterLink to="/" class="brand-name">{{ site.config.siteName }}</RouterLink>
      </div>
      <nav>
        <RouterLink to="/">Home</RouterLink>
        <RouterLink to="/features">Features</RouterLink>
        <RouterLink to="/about">About</RouterLink>
        <RouterLink v-if="auth.isSignedIn" to="/messages">Messages</RouterLink>
        <button
          v-if="auth.isSignedIn"
          type="button"
          class="btn btn-outline"
          :disabled="signingOut"
          @click="onSignOut"
        >
          {{ signingOut ? "Signing out..." : "Sign Out" }}
        </button>
        <RouterLink v-else to="/login" class="btn btn-outline" style="text-decoration: none">
          Sign In
        </RouterLink>
      </nav>
    </div>
  </header>
</template>
