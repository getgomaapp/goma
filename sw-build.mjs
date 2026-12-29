import fs from "node:fs";
if (process.argv[2]) process.chdir(process.argv[2]);
else process.chdir("dist");
const files = fs
  .readdirSync(".", { recursive: true })
  .filter((p) => fs.statSync(p).isFile() && p !== "sw.js");
fs.writeFileSync(
  "sw.js",
  `
const prefix="goma:"+self.registration.scope+":", key=prefix+"${Date.now()}", files=${JSON.stringify(files)}
self.addEventListener('install',e=>e.waitUntil(caches.open(key).then(c=>c.addAll(files))))
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(prefix)&&k!==key).map(k=>caches.delete(k)))).then(()=>self.clients.claim())))
self.addEventListener('fetch',e=>{
 const url=new URL(e.request.url)
 if(e.request.method!=='GET'||!url.href.startsWith(self.registration.scope))return
 const file=url.pathname.slice(new URL(self.registration.scope).pathname.length)||'index.html'
 if(files.includes(file))e.respondWith(caches.open(key).then(c=>c.match(file)).then(r=>r||fetch(e.request)))
})
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(self.clients.openWindow(self.registration.scope+'#due'))})
`,
);
