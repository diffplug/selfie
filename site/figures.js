// What the animated figures share.

// With reduced motion, nothing plays by itself.
export const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

// The curve a moving thing follows from one place to the next.
export const glide = "cubic-bezier(0.45, 0, 0.25, 1)";

// A stepped figure shows step n, and its step buttons say which one is pressed.
export const show = (figure, n) => {
  figure.dataset.step = n;
  figure.querySelectorAll("[data-step-to]").forEach((step) => step.setAttribute("aria-pressed", String(step.dataset.stepTo === String(n))));
};

// ready() resolves once el is at least threshold on screen and open() holds. Call wake() after anything open() reads changes, and stop() when nothing will wait again.
export const gate = (el, threshold, open = () => true) => {
  let visible = false;
  let resume = null;
  const go = () => visible && open();
  const wake = () => {
    if (go() && resume) { resume(); resume = null; }
  };
  const watch = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    wake();
  }, { threshold });
  watch.observe(el);
  return {
    ready: () => (go() ? Promise.resolve() : new Promise((done) => { resume = done; })),
    wake,
    stop: () => watch.disconnect(),
  };
};
