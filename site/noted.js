// "Built for your agent": each step plays out with a cursor standing in for the person.
// 1 and 2: drag a box, type a note, and save it to the shelf. 3: open the shelf and Copy all.
// Until someone presses a step, the steps play in a loop while the figure is on screen; after that, each press plays its step once.
// With reduced motion, nothing plays by itself, and a press shows where its step ends.
// points.js handles the step buttons and sends a "step" event on a press.
import { gate, glide, show, still } from "./figures.js";

const figure = document.querySelector(".noted");
if (figure) {
  const caption = figure.querySelector("figcaption");
  const cursor = figure.querySelector(".noted-cursor");
  const page = figure.querySelector(".noted-page");
  const reject = figure.querySelector(".reject");
  const text = figure.querySelector(".reject-text");
  const save = figure.querySelector(".reject-save");
  const head = figure.querySelector(".shelf-head");
  const count = figure.querySelector(".shelf-count");
  const copy = figure.querySelector(".shelf-copy");
  const NOTES = ["The rows feel cramped.", "Too quiet. Should this be the page's main action?"];

  // Each play takes a turn; starting a new one ends the old one at its next wait.
  let turn = 0;
  class Stale extends Error {}
  const check = (mine) => { if (mine !== turn) throw new Stale(); };
  const sleep = async (ms, mine) => { await new Promise((done) => setTimeout(done, ms)); check(mine); };
  const finish = async (animation, mine) => { await animation.finished.catch(() => {}); check(mine); };

  // Points in the figure's own pixels, where the cursor moves.
  const corner = () => figure.getBoundingClientRect();
  const onPage = (x, y) => {
    const m = page.getScreenCTM();
    const o = corner();
    return [m.a * x + m.c * y + m.e - o.left, m.b * x + m.d * y + m.f - o.top];
  };
  const middle = (el, dx = 0) => {
    const r = el.getBoundingClientRect();
    const o = corner();
    return [r.left + r.width / 2 - o.left + dx, r.top + r.height / 2 - o.top];
  };
  const tip = ([x, y]) => `translate(${x - 2}px, ${y - 2}px)`;
  let at = [0, 0];
  const place = (point) => { at = point; cursor.style.transform = tip(point); };
  const move = async (to, ms, mine) => {
    const from = at;
    place(to);
    await finish(cursor.animate([{ transform: tip(from) }, { transform: tip(to) }], { duration: ms, easing: glide }), mine);
  };
  const fade = (el, show) => el.animate([{ opacity: show ? 0 : 1 }, { opacity: show ? 1 : 0 }], { duration: 200, fill: "forwards" });
  const press = (el) => el.animate([{ transform: "scale(1)" }, { transform: "scale(0.92)" }, { transform: "scale(1)" }], { duration: 240 });

  // notes: boxes drawn on the image. shelf: notes saved to the shelf.
  const set = ({ notes, shelf = notes, writing = false, open = false }) => {
    figure.dataset.notes = notes;
    figure.dataset.shelf = shelf;
    count.textContent = shelf;
    figure.classList.toggle("is-writing", writing);
    figure.classList.toggle("is-open", open);
    text.classList.remove("is-typing");
    copy.textContent = "Copy all";
  };

  async function write(n, mine) {
    set({ notes: n });
    text.textContent = "";
    const note = figure.querySelector(`.noted-mark[data-note="${n + 1}"]`);
    const box = note.querySelector(".note-box");
    const [x, y, w, h] = ["x", "y", "width", "height"].map((k) => Number(box.getAttribute(k)));
    place(onPage(x + w * 0.55, y - 46));
    fade(cursor, true);
    await sleep(200, mine);
    await move(onPage(x, y), 600, mine);

    // Drag out the box; its tag shows once it's drawn.
    figure.dataset.notes = n + 1;
    box.animate([{ transform: "scale(0)" }, { transform: "scale(1)" }], { duration: 750, easing: glide });
    note.querySelectorAll(".note-tag, .note-tag-text").forEach((el) => el.animate([{ opacity: 0 }, { opacity: 0, offset: 0.8 }, { opacity: 1 }], { duration: 950 }));
    await move(onPage(x + w, y + h), 750, mine);
    await sleep(250, mine);

    figure.classList.add("is-writing");
    text.classList.add("is-typing");
    await sleep(400, mine);
    for (let i = 1; i <= NOTES[n].length; i++) {
      text.textContent = NOTES[n].slice(0, i);
      await sleep(28 + Math.random() * 30, mine);
    }
    await sleep(350, mine);
    await move(middle(save), 650, mine);
    press(save);
    await sleep(260, mine);

    // Saved: the window drops into the shelf, which counts it.
    text.classList.remove("is-typing");
    const [rx, ry] = middle(reject);
    const [hx, hy] = middle(head);
    const drop = reject.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${hx - rx}px, ${hy - ry}px) scale(0.15)`, opacity: 0 }], { duration: 480, easing: "cubic-bezier(0.55, 0, 1, 0.45)", fill: "forwards" });
    fade(cursor, false);
    await finish(drop, mine);
    set({ notes: n + 1 });
    count.animate([{ transform: "scale(1)" }, { transform: "scale(1.6)" }, { transform: "scale(1)" }], { duration: 380, easing: glide });
    await sleep(300, mine);
    drop.cancel();
  }

  async function send(mine) {
    set({ notes: 2 });
    const [hx, hy] = middle(head, -60);
    place([hx + 20, hy - 70]);
    fade(cursor, true);
    await sleep(250, mine);
    await move([hx, hy], 650, mine);
    press(head);
    await sleep(150, mine);
    figure.classList.add("is-open");
    await sleep(800, mine);
    await move(middle(copy), 650, mine);
    press(copy);
    await sleep(150, mine);
    copy.textContent = "Copied";
    await sleep(700, mine);
    fade(cursor, false);
  }

  const play = (n, mine) => {
    figure.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
    show(figure, n);
    return n < 2 ? write(n, mine) : send(mine);
  };
  const quietly = (promise) => promise.catch((error) => { if (!(error instanceof Stale)) throw error; });

  // The shelf's head is a shortcut to step 3, as in the review UI, where it opens the shelf.
  head.addEventListener("click", () => figure.querySelector('[data-step-to="2"]').click());

  // A press ends the loop: its turn makes the loop's play stale.
  let looping = !still;
  const screen = looping ? gate(figure, 0.5) : null;
  figure.addEventListener("step", ({ detail: n }) => {
    looping = false;
    screen?.stop();
    const mine = ++turn;
    if (!still) return quietly(play(n, mine));
    set({ notes: Math.min(n + 1, 2), open: n === 2 });
  });

  if (looping) {
    // A caption that changes by itself shouldn't be read out each time.
    caption.setAttribute("aria-live", "off");
    quietly((async () => {
      for (let n = 0; ; n = (n + 1) % 3) {
        await screen.ready();
        if (!looping) return;
        const mine = ++turn;
        await play(n, mine);
        await sleep(n === 2 ? 3000 : 1400, mine);
      }
    })());
  }
}
