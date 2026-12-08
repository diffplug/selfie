// A stepped figure steps when someone presses a step. With data-autoplay, it also steps itself every that many milliseconds while it's on screen, until the first press; never with reduced motion. The quickstart prompt copies on a press.
// The agent figure, .noted, plays its own steps in noted.js.
(() => {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.querySelectorAll("figure[data-step]:not(.noted)").forEach((figure) => {
    const steps = [...figure.querySelectorAll("[data-step-to]")];
    const caption = figure.querySelector("figcaption");
    const show = (n) => {
      figure.dataset.step = n;
      steps.forEach((step) => step.setAttribute("aria-pressed", String(step.dataset.stepTo === String(n))));
    };
    let stop = () => {};
    const dwell = Number(figure.dataset.autoplay);
    if (dwell && !still) {
      // A caption that changes by itself shouldn't be read out each time.
      caption?.setAttribute("aria-live", "off");
      let timer = null;
      const next = () => {
        timer = setTimeout(() => {
          show((Number(figure.dataset.step) + 1) % steps.length);
          next();
        }, dwell);
      };
      const watch = new IntersectionObserver(([entry]) => {
        clearTimeout(timer);
        if (entry.isIntersecting) next();
      }, { threshold: 0.5 });
      watch.observe(figure);
      stop = () => {
        clearTimeout(timer);
        watch.disconnect();
        caption?.setAttribute("aria-live", "polite");
      };
    }
    steps.forEach((step) => {
      step.addEventListener("click", () => {
        stop();
        show(step.dataset.stepTo);
      });
    });
  });

  document.querySelectorAll("[data-copy]").forEach((button) => {
    const label = button.textContent;
    let reset;
    button.addEventListener("click", async () => {
      const text = document.getElementById(button.dataset.copy).textContent;
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = "Copied";
      } catch {
        button.textContent = "Select it and copy";
      }
      clearTimeout(reset);
      reset = setTimeout(() => { button.textContent = label; }, 2000);
    });
  });
})();
