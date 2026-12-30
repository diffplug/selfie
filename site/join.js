// The beta ask, where the shutter lands.
(() => {
  const beta = document.getElementById("join");
  if (!beta) return;
  const ask = beta.querySelector('a[href^="mailto:"].btn');

  // The shutter is a link to #join: bring the beta ask into view and put focus on its button.
  document.querySelectorAll('a[href="#join"]').forEach((link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      beta.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
      ask.focus({ preventScroll: true });
      history.replaceState(null, "", "#join");
    });
  });
})();
