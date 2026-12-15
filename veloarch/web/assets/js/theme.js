// Applies the saved colour theme before the first paint (a classic script in <head>, so the page never flashes the
// wrong theme). The module code (lib/store.js) owns the theme afterwards. Values: "light" | "dark" | "system".
(function () {
  var theme = "light";
  try {
    theme = window.localStorage.getItem("veloarch.theme") || "light";
  } catch (e) {
    // storage blocked (private mode, policy): keep the light theme
  }
  if (theme !== "light" && theme !== "dark" && theme !== "system") theme = "light";
  document.documentElement.setAttribute("data-theme", theme);
})();
