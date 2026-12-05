/**
 * Routes. Every page except /login sits inside the app shell (sidebar + top bar) and needs a signed-in session (see stores/session.ts).
 * Deep links work: /people/E-006?asOf=2027-01-15, /audit, /rules …
 */
import { watch } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import AppShell from "./components/layout/AppShell.vue";
import { store } from "./stores/app";
import { endReason, signedIn } from "./stores/session";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/login", name: "login", component: () => import("./views/LoginView.vue"), meta: { public: true, title: "Sign in" } },
    {
      path: "/",
      component: AppShell,
      children: [
        { path: "", name: "dashboard", component: () => import("./views/DashboardView.vue"), meta: { title: "Dashboard" } },
        { path: "people/:id?", name: "people", component: () => import("./views/people/PeopleView.vue"), meta: { title: "People" } },
        { path: "groups", name: "groups", component: () => import("./views/groups/GroupsView.vue"), meta: { title: "Groups" } },
        { path: "rules", name: "rules", component: () => import("./views/rules/RulesView.vue"), meta: { title: "Rules" } },
        { path: "onboard", name: "onboard", component: () => import("./views/OnboardView.vue"), meta: { title: "Onboard" } },
        { path: "audit", name: "audit", component: () => import("./views/audit/AuditView.vue"), meta: { title: "Audit log" } },
      ],
    },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});

router.beforeEach((to) => {
  if (!to.meta.public && !signedIn.value) return { name: "login", query: to.fullPath === "/" ? {} : { redirect: to.fullPath } };
  if (to.name === "login" && signedIn.value) return { name: "dashboard" };
});

// When the session ends (sign-out, 60 minutes up, or the API rejects the token), drop cached data and go to
// sign-in. After an expiry, come back to the same page once signed in again.
watch(signedIn, (isIn) => {
  if (isIn) return;
  store.ready = false;
  const here = router.currentRoute.value;
  if (here.meta.public) return;
  const back = endReason.value !== "signed-out" && here.fullPath !== "/" ? { redirect: here.fullPath } : {};
  router.replace({ name: "login", query: back });
});

router.afterEach((to) => {
  document.title = `${to.meta.title ? `${String(to.meta.title)} · ` : ""}Foresight`;
});
