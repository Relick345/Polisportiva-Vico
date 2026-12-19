/* Service worker · Polisportiva Vico
   - la pagina si scarica sempre aggiornata dalla rete (se c'è), altrimenti si apre dalla copia salvata
   - librerie e font vengono salvati per aprire l'app più in fretta
   - i dati (Firebase) non passano di qui: restano sempre in tempo reale
   - le notifiche push arrivano qui quando l'app è chiusa (solo se un Cloud Function le invia) */
const V='vico-v3',SHELL=['./','icon-192.png','icon-512.png','logo.png'];
const LIBS=['cdn.tailwindcss.com','cdn.jsdelivr.net','fonts.googleapis.com','fonts.gstatic.com','www.gstatic.com'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const r=e.request;if(r.method!=='GET')return;
  const u=new URL(r.url);
  if(r.mode==='navigate'){
    e.respondWith(fetch(r).then(x=>{const c=x.clone();caches.open(V).then(k=>k.put('./',c));return x}).catch(()=>caches.match('./')));
    return;
  }
  if(u.origin===location.origin||LIBS.includes(u.hostname)){
    e.respondWith(caches.match(r).then(hit=>{
      const net=fetch(r).then(x=>{if(x&&(x.ok||x.type==='opaque')){const c=x.clone();caches.open(V).then(k=>k.put(r,c))}return x}).catch(()=>hit);
      return hit||net;
    }));
  }
});

/* Notifiche push (Firebase Cloud Messaging), isolate in try/catch:
   se gstatic non risponde o Messaging non è configurato, la cache sopra
   (l'offline in palestra) deve continuare a funzionare lo stesso. */
try{
  importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
  importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');
  firebase.initializeApp({apiKey:"AIzaSyAkkXqDZlSJUwdjFWkvoUfHagvAQJA9pWQ",authDomain:"vico-f7511.firebaseapp.com",projectId:"vico-f7511",storageBucket:"vico-f7511.firebasestorage.app",messagingSenderId:"33132981262",appId:"1:33132981262:web:245696feacf34c70a8205f"});
  const messaging=firebase.messaging();
  messaging.onBackgroundMessage(p=>{
    const n=p.notification||{};
    self.registration.showNotification(n.title||'Polisportiva Vico',{body:n.body||'',icon:'icon-192.png',badge:'icon-192.png',data:p.data||{}});
  });
}catch(e){}
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window'}).then(cs=>{
    for(const c of cs)if('focus' in c)return c.focus();
    if(self.clients.openWindow)return self.clients.openWindow('./');
  }));
});
