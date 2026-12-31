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
