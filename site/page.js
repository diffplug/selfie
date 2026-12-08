// Safari colours the strip behind a phone's status bar, and whatever shows past either end of the page, from the body's background. It's sky, like the hero, until the footer is on screen, and then ink, like the footer.
const footer = document.querySelector(".footer");
if (footer) {
  new IntersectionObserver(([entry]) => {
    document.body.classList.toggle("at-footer", entry.isIntersecting);
  }).observe(footer);
}
