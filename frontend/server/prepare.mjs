import { readFileSync, writeFileSync } from "node:fs";
const read = (name) =>
  JSON.parse(readFileSync("public/replays/" + name + ".json", "utf8"));
const clips = {};
for (const { id, spaces } of read("index")) {
  const d = read(id);
  const video = readFileSync("public/replays/" + id + ".mp4");
  if (video.toString("ascii", 4, 8) !== "ftyp")
    throw Error("Invalid video " + id);
  if (!spaces) continue;
  const rows = d.predictions ?? d.labels;
  if (
    rows.length !== d.photos ||
    rows.some((row) => row.length !== spaces) ||
    d.polys.length !== spaces
  )
    throw Error("Invalid labels " + id);
  clips[id] = {
    title: [d.lot, d.weather, d.day].filter(Boolean).join(" · "),
    step: d.step,
    rows,
    points: d.polys.map((poly) =>
      [0, 1].map(
        (i) =>
          poly.reduce((n, p) => n + p[i], 0) / poly.length / (i ? 720 : 1280),
      ),
    ),
  };
}
const groups = read("gallery");
for (const group of groups) {
  let count = 0;
  for (const name of group.pages) {
    const bytes = readFileSync("public/replays/" + name + ".webp");
    if (bytes.toString("ascii", 8, 12) !== "WEBP")
      throw Error("Invalid sheet " + name);
    count += read(name).length;
  }
  if (count !== group.count) throw Error("Incomplete gallery " + group.name);
}
console.log(
  read("index").length,
  "recordings,",
  Object.keys(clips).length,
  "labeled clips,",
  groups.reduce((n, g) => n + g.count, 0),
  "pictures",
);
writeFileSync("server/clips.generated.json", JSON.stringify(clips));
