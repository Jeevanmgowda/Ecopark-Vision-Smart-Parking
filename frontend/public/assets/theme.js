// Runs before the first paint, so a saved theme never flashes. The server's
// content security policy forbids inline scripts, hence a file of its own.
(function () {
  var root = document.documentElement;
  var choice = null;
  try {
    choice =
      localStorage.getItem("theme") || localStorage.getItem("parksense-theme");
    if (localStorage.getItem("motion") === "reduced") root.classList.add("reduce");
  } catch (e) {
    /* storage is blocked: follow the system */
  }
  var dark =
    choice === "dark" ||
    (choice !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
})();
