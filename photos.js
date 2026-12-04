// Profile photos: yours and your mutual friends' (the database only ever gives those). Asked for in one batch per
// moment, cached for the visit, drawn into a face circle when they arrive. A face without a photo stays as it was
// (an avatar, an emoji or an initial).
//
//   facePhoto(spanEl, code, backend)     setMyPhoto(backend, file)     dropMyPhoto(backend, code)
const cache = new Map();     // code -> data URL, or null for "has none"
let wanted = new Map(), timer = 0;

export function facePhoto(face, code, backend){
  if (!face || !code || !backend || backend.mode !== "live" || !(backend.signedIn && backend.signedIn())) return;
  if (cache.has(code)){ paint(face, cache.get(code)); return; }
  if (!wanted.has(code)) wanted.set(code, []);
  wanted.get(code).push(face);
  if (!timer) timer = setTimeout(() => flush(backend), 30);
}
async function flush(backend){
  const batch = wanted; wanted = new Map(); timer = 0;
  let got = {};
  try{ got = (await backend.rpc("profile_photos", { codes: [...batch.keys()].slice(0, 200) }, true)) || {}; }catch{ return; }
  for (const [code, faces] of batch){
    const src = got[code] ? "data:image/jpeg;base64," + got[code] : null;
    cache.set(code, src);
    faces.forEach(f => paint(f, src));
  }
}
function paint(face, src){
  if (!src) return;
  const img = document.createElement("img"); img.alt = ""; img.decoding = "async"; img.src = src;
  face.classList.add("has-photo"); face.replaceChildren(img);
}

// A square crop from the middle of the photo, 320 px, as small as it goes (the database takes up to 80 KB).
async function squareJpeg(file, size = 320){
  const bmp = await (typeof createImageBitmap === "function" ? createImageBitmap(file, { imageOrientation: "from-image" }) : new Promise((ok, no) => {
    const i = new Image(), u = URL.createObjectURL(file); i.onload = () => { URL.revokeObjectURL(u); ok(i); }; i.onerror = () => { URL.revokeObjectURL(u); no(new Error("bad photo")); }; i.src = u; }));
  const s = Math.min(bmp.width, bmp.height), c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, size, size);
  g.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
  if (bmp.close) bmp.close();
  let q = .85, url = c.toDataURL("image/jpeg", q);
  while (url.length * .75 > 70000 && q > .4){ q -= .15; url = c.toDataURL("image/jpeg", q); }
  return url;
}
export async function setMyPhoto(backend, code, file){
  const url = await squareJpeg(file);
  await backend.rpc("set_profile_photo", { pic: url.slice(url.indexOf(",") + 1) }, true);
  if (code) cache.set(code, url);
  return url;
}
export async function dropMyPhoto(backend, code){
  await backend.rpc("set_profile_photo", { pic: null }, true);
  if (code) cache.set(code, null);
}
