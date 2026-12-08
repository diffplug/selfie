// The name in the hero headline: a lens flare goes off somewhere over it every half second to second and a bit, like a camera catching it. Only while it's on screen; never with reduced motion.
import { gate, still } from "./figures.js";

const name = document.querySelector(".hero h1 .name");
if (name && !still) {
  const rand = (low, high) => low + Math.random() * (high - low);
  const { ready } = gate(name, 0);
  const flare = () => {
    const el = document.createElement("span");
    el.className = "flare";
    el.setAttribute("aria-hidden", "true");
    const w = name.offsetWidth;
    const h = name.offsetHeight;
    // Anywhere over the word, or a little past its edges.
    el.style.left = `${rand(-0.15 * h, w + 0.15 * h)}px`;
    el.style.top = `${rand(0, h)}px`;
    el.style.setProperty("--size", `${rand(0.75, 1.2) * h}px`);
    name.append(el);
    el.animate([
      { opacity: 0, transform: "scale(0.2)" },
      { opacity: 1, transform: "scale(1)", offset: 0.22 },
      { opacity: 0, transform: "scale(0.7)" },
    ], { duration: 420, easing: "ease-out" }).finished.then(() => el.remove());
  };
  (async () => {
    for (;;) {
      await ready();
      await new Promise((done) => setTimeout(done, rand(500, 1300)));
      flare();
    }
  })();
}
