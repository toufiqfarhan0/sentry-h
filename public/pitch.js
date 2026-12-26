const slides = Array.from(document.querySelectorAll(".slide"));
const counter = document.getElementById("counter");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const dotsWrap = document.getElementById("dots");

let current = 0;

function renderDots() {
  dotsWrap.innerHTML = slides
    .map(
      (_, i) =>
        `<button type="button" class="dot${i === current ? " active" : ""}" aria-label="Slide ${i + 1}" data-index="${i}"></button>`
    )
    .join("");
  for (const btn of dotsWrap.querySelectorAll(".dot")) {
    btn.addEventListener("click", () => go(Number(btn.dataset.index)));
  }
}

function go(nextIndex) {
  current = Math.max(0, Math.min(slides.length - 1, nextIndex));
  slides.forEach((s, i) => s.classList.toggle("active", i === current));
  counter.textContent = `${String(current + 1).padStart(2, "0")} / ${String(slides.length).padStart(2, "0")}`;
  prevBtn.disabled = current === 0;
  nextBtn.disabled = current === slides.length - 1;
  renderDots();
}

prevBtn.addEventListener("click", () => go(current - 1));
nextBtn.addEventListener("click", () => go(current + 1));

window.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (e.key === "ArrowRight" || (e.key === " " && tag !== "BUTTON" && tag !== "A")) {
    e.preventDefault();
    go(current + 1);
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    go(current - 1);
  }
});

go(0);
