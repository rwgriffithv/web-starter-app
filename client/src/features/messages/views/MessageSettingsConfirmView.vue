<script setup lang="ts">
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import ConfirmAddressForm from "../components/ConfirmAddressForm.vue";
import MessageNav from "../components/MessageNav.vue";
import { INVALID_VERIFICATION_MESSAGE } from "../errors";

const auth = useAuthStore();
const route = useRoute();

const token = computed<string | null>(() => {
  const raw = route.query.token;
  return typeof raw === "string" && raw.length > 0 && raw.length <= 1024 ? raw : null;
});
</script>

<template>
  <main class="page">
    <div class="container message-container">
      <h1>Confirm email address</h1>
      <template v-if="!auth.user">
        <p>Sign in in another tab, then reload this page.</p>
      </template>
      <template v-else>
        <MessageNav back />
        <template v-if="token === null">
          <p>{{ INVALID_VERIFICATION_MESSAGE }}</p>
          <RouterLink to="/messages/settings">Go to message settings</RouterLink>
        </template>
        <template v-else>
          <p>Confirm this email address to receive message notifications.</p>
          <ConfirmAddressForm :token="token" />
        </template>
      </template>
    </div>
  </main>
</template>
