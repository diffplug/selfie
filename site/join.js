// The beta ask. The shutter, and the cloud sending someone here after it signed them out, both land on it.
(() => {
  const beta = document.getElementById("join");
  if (!beta) return;
  const ask = beta.querySelector('a[href^="mailto:"].btn');
  const status = beta.querySelector(".beta-status");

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

  // Someone signed in to app.selfie.dev before it's open to them, and the app sent them to #join=<email>.
  // Their address isn't needed here, so it leaves the address bar at once. Say why they're here.
  if (/^#join=/.test(location.hash)) {
    history.replaceState(null, "", "#join");
    status.textContent = "Selfie's GitHub App is in beta. Email us, and we'll add you.";
    // After load, since the browser's own scroll to the fragment would otherwise take focus away again.
    const arrive = () => {
      beta.scrollIntoView({ block: "center" });
      ask.focus({ preventScroll: true });
    };
    if (document.readyState === "complete") arrive();
    else addEventListener("load", arrive, { once: true });
  }
})();
