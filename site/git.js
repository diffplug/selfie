// "It works just like Git": the robot on your machine and the one in the cloud take turns. Each photographs one changed component, boxes it, and sends only that photo, under its new hash, to the other.
// The button in its corner pauses and plays it. Still, with no button, with reduced motion.
const figure = document.querySelector(".git-art");
if (figure && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const svg = figure.querySelector(":scope > svg");
  const trail = svg.querySelector(".git-trail");
  const slots = (side) => [...svg.querySelectorAll(`.git-slot[data-side="${side}"]`)];
  const sides = { ground: slots("ground"), cloud: slots("cloud") };
  const robot = (side) => svg.querySelector(`.git-robot[data-side="${side}"]`);
  const ease = "cubic-bezier(0.23, 1, 0.32, 1)";
  // Waits are animations too, so pausing every animation in the figure pauses the whole exchange.
  const sleep = (ms) => svg.animate([], { duration: ms }).finished;
  const at = (slot) => slot.getAttribute("transform").match(/-?[\d.]+/g).map(Number);

  // A turn starts only while the figure is on screen and not paused; pausing mid-turn holds every animation where it is.
  let visible = false;
  let paused = false;
  let resume = null;
  const ready = () => (visible && !paused ? Promise.resolve() : new Promise((done) => { resume = done; }));
  const wake = () => {
    if (visible && !paused && resume) { resume(); resume = null; }
  };
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    wake();
  }, { threshold: 0.35 }).observe(figure);

  const button = figure.querySelector(".git-pause");
  button.hidden = false;
  button.addEventListener("click", () => {
    paused = !paused;
    // Only what's mid-flight: play() would rerun a finished animation that holds its end.
    svg.getAnimations({ subtree: true }).forEach((animation) => {
      if (paused && animation.playState === "running") animation.pause();
      if (!paused && animation.playState === "paused") animation.play();
    });
    button.setAttribute("aria-label", paused ? "Play the animation" : "Pause the animation");
    button.classList.toggle("is-paused", paused);
    wake();
  });

  // The new version wipes in from the left as the old one is wiped off ahead of it, along one edge, so their hashes never overlap.
  const wipe = (slot, version) => {
    const next = slot.querySelector(`.git-v${version}`);
    const prev = slot.querySelector(`.git-v:not(.git-v${version})`);
    const timing = { duration: 520, easing: "cubic-bezier(0.65, 0, 0.35, 1)" };
    prev.classList.add("is-under");
    slot.dataset.v = version;
    next.animate([{ clipPath: "inset(-8% 108% -8% -8%)" }, { clipPath: "inset(-8% -8% -8% -8%)" }], timing);
    prev.animate([{ clipPath: "inset(-8% -8% -8% -8%)" }, { clipPath: "inset(-8% -8% -8% 108%)" }], timing)
      .finished.then(() => prev.classList.remove("is-under"));
  };

  async function turn(from, to, i) {
    const arm = robot(from).querySelector(".git-arm");
    const flash = robot(from).querySelector(".git-flash");
    const src = sides[from][i];
    const dst = sides[to][i];

    robot(from).classList.add("is-snapping");
    await arm.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(-125deg)" }], { duration: 450, easing: ease, fill: "forwards" }).finished;
    flash.animate([{ opacity: 0, transform: "scale(0.4)" }, { opacity: 1, transform: "scale(1.1)", offset: 0.35 }, { opacity: 0, transform: "scale(1.3)" }], { duration: 500 });
    await sleep(140);
    const version = src.dataset.v === "0" ? "1" : "0";
    wipe(src, version);
    src.classList.add("is-marked");
    arm.animate([{ transform: "rotate(-125deg)" }, { transform: "rotate(0deg)" }], { duration: 500, delay: 300, easing: ease, fill: "forwards" });
    // Put away as the arm starts down, so it never hangs past the feet.
    sleep(300).then(() => robot(from).classList.remove("is-snapping"));
    await sleep(800);

    // Only the changed photo travels; the other two are already there.
    const [x0, y0] = at(src);
    const [x1, y1] = at(dst);
    const cx = (x0 + x1) / 2 + (to === "cloud" ? 120 : -120);
    const cy = (y0 + y1) / 2;
    const point = (t) => [(1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t ** 2 * x1, (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t ** 2 * y1];
    const flyer = src.cloneNode(true);
    flyer.removeAttribute("data-side");
    svg.append(flyer);
    trail.setAttribute("d", `M${x0 + 42} ${y0 + 38} Q${cx + 42} ${cy + 38} ${x1 + 42} ${y1 + 38}`);
    trail.animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1600 });
    const frames = Array.from({ length: 17 }, (_, k) => {
      const t = k / 16;
      const [x, y] = point(t);
      return { transform: `translate(${x}px, ${y}px) scale(${1 + 0.18 * Math.sin(Math.PI * t)})` };
    });
    await flyer.animate(frames, { duration: 1300, easing: "cubic-bezier(0.45, 0, 0.25, 1)" }).finished;
    // The copy lands exactly on its slot, so the swap underneath can't be seen.
    dst.dataset.v = version;
    flyer.remove();
    dst.classList.add("is-marked");
    await sleep(900);
    src.classList.remove("is-marked");
    dst.classList.remove("is-marked");
  }

  (async () => {
    const order = [1, 2, 0];
    for (let n = 0; ; n += 2) {
      await ready();
      await sleep(700);
      await turn("ground", "cloud", order[n % 3]);
      await ready();
      await sleep(700);
      await turn("cloud", "ground", order[(n + 1) % 3]);
    }
  })();
}
