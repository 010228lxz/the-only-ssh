const descriptions = [
  "Preview a file beside your shell while keeping an eye on CPU and memory.",
  "Open SFTP in its own tab to browse directories and transfer files.",
  "Review Docker containers and open their logs from the same session.",
  "Switch to a light workspace with the terminal, files and monitor together.",
];
const choices = document.querySelectorAll(".switcher button");
const screen = document.querySelector(".screen");
choices.forEach((button,index) => button.onclick = () => {
  choices.forEach(item => item.setAttribute("aria-pressed",String(item===button)));
  screen.href = screen.firstElementChild.src = "assets/" + button.dataset.image + ".png";
  screen.firstElementChild.alt = document.querySelector("#description").textContent = descriptions[index];
  if (screen.getBoundingClientRect().top < 0) screen.scrollIntoView({block:"center"});
});
const dialog = document.querySelector("body > dialog");
const video = dialog.querySelector("video");
document.querySelector(".play").onclick = event => {
  event.preventDefault();
  dialog.showModal();
  video.play().catch(() => {});
};
dialog.querySelector("button").onclick = () => dialog.close();
dialog.onclose = () => video.pause();

document.querySelector(".replay").onclick = () => {
  const app = document.querySelector(".preview .app");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  app.getAnimations().forEach(animation => animation.cancel());
  app.animate(reduced ? [{opacity:1},{opacity:.4},{opacity:1}] : [
    {transform:"translateX(0)"},
    {transform:"translate(0,-12%) scale(1.08)",offset:.15},
    {transform:"translate(347%,-12%) scale(1.08)",offset:.65},
    {transform:"translateX(347%) scale(.8)",opacity:1,offset:.78},
    {transform:"translateX(347%) scale(.5)",opacity:0,offset:.9},
    {opacity:0}
  ],{duration:reduced ? 500 : 2300,easing:"ease-in-out"});
};
