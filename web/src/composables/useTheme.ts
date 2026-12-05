/** Light / dark theme. index.html applies the saved theme before first paint; this keeps it in sync afterwards. */
import { computed, ref, watch } from "vue";

type Theme = "light" | "dark";
const KEY = "foresight.theme";

export const theme = ref<Theme>(document.documentElement.dataset.theme === "dark" ? "dark" : "light");

watch(theme, (t) => {
  document.documentElement.dataset.theme = t;
  localStorage.setItem(KEY, t);
});

export const isDark = computed(() => theme.value === "dark");
export const toggleTheme = () => (theme.value = isDark.value ? "light" : "dark");
