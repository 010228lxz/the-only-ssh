// Draw the skyline once at the current resolution.
function landscape() {
  const canvas = document.querySelector("canvas");
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext("2d");
  ctx.scale(2,2);
  let seed = 19;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let n=0;n<w/3;n++) {
    ctx.fillStyle = 'rgba(244,238,255,' + rand()*.8 + ')';
    ctx.beginPath();
    ctx.arc(rand()*w,rand()*h*.62,rand()**3*1.1+.25,0,Math.PI*2);
    ctx.fill();
  }
  for (const [i,color] of ["#8c78c7","#6554a0","#433876","#2b2659","#181834","#090a14"].entries()) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0,h);
    let rough = 0;
    for (let x=0;x<=w;x++) {
      const u=x/w;
      rough = rough*.97 + (rand()-.5)*3;
      const ridge = Math.sin(u*19+i*2)*.028+Math.sin(u*48+i)*.012+Math.sin(u*97+i)*.005;
      ctx.lineTo(x,h*(.625+i*.056-.16*Math.abs(2*u-1)+ridge)+rough);
    }
    ctx.lineTo(w,h);
    ctx.fill();
  }
}
landscape();
window.addEventListener("resize",landscape);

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
const dialog = document.querySelector("dialog");
const video = dialog.querySelector("video");
document.querySelector(".play").onclick = event => {
  event.preventDefault();
  dialog.showModal();
  video.play().catch(() => {});
};
dialog.querySelector("button").onclick = () => dialog.close();
dialog.onclose = () => video.pause();

async function downloads() {
  const repo = "010228lxz/the-only-ssh";
  const tag = "v0.9.5";
  const status = document.querySelector("#status");
  const res = await fetch("https://api.github.com/repos/"+repo+"/releases/tags/"+tag);
  if (res.status === 404) {
    status.textContent = "Signed installers are in preparation. You can build from source today.";
    return;
  }
  if (!res.ok) return;
  const release = await res.json();
  if (release.draft || release.tag_name !== tag) return;
  const ready = name => release.assets.some(a => a.name===name && a.size>0 && a.state==="uploaded");
  const names = ["aarch64.dmg","x64.dmg","x64-setup.exe"].map(suffix=>"TheOnlySSH_0.9.5_"+suffix);
  if (!names.every(name => ready(name) && ready(name+".sig"))) {
    status.textContent = "Signed installers are in preparation. You can build from source today.";
    return;
  }
  status.textContent = "Choose your installer for macOS 11 or later, or Windows 10 and 11.";
  document.querySelectorAll(".packages div").forEach((card,i) => {
    const link = document.createElement("a");
    link.href = "https://github.com/"+repo+"/releases/download/"+tag+"/"+names[i];
    link.textContent = "Download ↓";
    link.setAttribute("aria-label","Download for "+card.innerText);
    card.append(link);
  });
}
downloads().catch(() => {}); // Keep the Releases link usable offline or when rate limited.
