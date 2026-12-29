// Run user expressions away from the UI thread. The viewer terminates this
// worker if a pathological expression takes too long.
self.onmessage = ({data}: MessageEvent<{include:string; exclude:string; lines:string[]}>) => {
  try {
    const include = new RegExp(data.include, "i");
    const exclude = data.exclude && new RegExp(data.exclude, "i");
    const indices: number[] = [];
    data.lines.forEach((line,i) => {
      if (include.test(line) && !(exclude && exclude.test(line))) indices.push(i);
    });
    self.postMessage({indices});
  } catch { self.postMessage({error:"Invalid filter expression"}); }
};
export {};
