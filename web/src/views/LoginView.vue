<script setup lang="ts">
/**
 * Sign-in. The API checks the credentials and issues a Bearer token valid for 60 minutes (stores/session.ts).
 * The demo credentials are shown as a hint; the server holds the only copy of the password, as a scrypt hash.
 */
import AppIcon from "@/components/AppIcon.vue";
import ThemeToggle from "@/components/ThemeToggle.vue";
import { endReason, signIn } from "@/stores/session";
import { computed, nextTick, ref } from "vue";
import { useRoute, useRouter } from "vue-router";

const DEMO = { username: "admin", password: "foresight@123" };

const router = useRouter();
const route = useRoute();
const username = ref("");
const password = ref("");
const showPassword = ref(false);
const error = ref("");
const busy = ref(false);
const shake = ref(false);
const passwordInput = ref<HTMLInputElement>();

const notice = computed(() =>
  error.value
    ? ""
    : endReason.value === "expired"
      ? "Your session expired after 60 minutes. Sign in again to continue."
      : endReason.value === "rejected"
        ? "Your session is no longer valid. Sign in again to continue."
        : "",
);

async function submit() {
  if (busy.value) return;
  if (!username.value.trim() || !password.value) return fail("Enter your username and password.");
  busy.value = true;
  const problem = await signIn(username.value.trim(), password.value);
  busy.value = false;
  if (problem) return fail(problem);
  const to = typeof route.query.redirect === "string" && route.query.redirect.startsWith("/") ? route.query.redirect : "/";
  await router.replace(to);
}

async function fail(message: string) {
  error.value = message;
  shake.value = false;
  await nextTick();
  shake.value = true;
  passwordInput.value?.select();
}
</script>

<template>
  <div class="login">
    <div class="login-art">
      <div class="logo">Foresight<b>.</b></div>
      <h1>Every employee, the right policies, on any date.</h1>
      <p>
        Define rules once. Foresight resolves pay schedules, time off, benefits, app access and training for everyone, explains every decision, and
        reconciles automatically when people or rules change.
      </p>
      <div class="pills"><span>Rule-based assignment</span><span>Deterministic conflicts</span><span>Effective-dated</span><span>Full audit trail</span></div>
    </div>
    <div class="login-form">
      <ThemeToggle class="corner" />
      <form :class="{ shake }" autocomplete="on" novalidate @submit.prevent="submit">
        <div class="logo" style="padding: 0 0 10px; font-size: 22px">Foresight<b>.</b></div>
        <h2>Welcome back</h2>
        <p class="lead">Sign in to the HR admin console.</p>
        <label class="field">
          <span>Username</span>
          <input v-model="username" class="f" name="username" autocomplete="username" placeholder="Enter username" autofocus />
        </label>
        <label class="field">
          <span>Password</span>
          <div class="pw">
            <input
              ref="passwordInput"
              v-model="password"
              class="f"
              name="password"
              :type="showPassword ? 'text' : 'password'"
              autocomplete="current-password"
              placeholder="Enter password"
            />
            <button type="button" class="iconbtn" :title="showPassword ? 'Hide password' : 'Show password'" @click="showPassword = !showPassword">
              <AppIcon name="eye" :size="16" />
            </button>
          </div>
        </label>
        <div v-if="notice" class="notice" role="status">{{ notice }}</div>
        <div class="err" role="alert">{{ error }}</div>
        <button class="btn red" type="submit" :disabled="busy">{{ busy ? "Signing in…" : "Sign in" }}</button>
        <div class="hint">
          Demo credentials: <code>{{ DEMO.username }}</code> / <code>{{ DEMO.password }}</code>
        </div>
      </form>
    </div>
  </div>
</template>
