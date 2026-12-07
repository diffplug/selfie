// A stepped figure (the 9-slice, the note and its answer) steps only when someone presses a step, and the quickstart prompt copies on a press.
(() => {
  document.querySelectorAll("figure[data-step]").forEach((figure) => {
    const steps = figure.querySelectorAll("[data-step-to]");
    steps.forEach((step) => {
      step.addEventListener("click", () => {
        figure.dataset.step = step.dataset.stepTo;
        steps.forEach((other) => other.setAttribute("aria-pressed", String(other === step)));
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
