import { creaGoogle, daGoogle, openLibrary, cercaLibri, creaNovita, isoData, traGiorni } from './catalogo.js';

/* ---------- utilità ---------- */
const $ = (s, r = document) => r.querySelector(s);
const senzaRete = e => e instanceof TypeError && /fetch|load|network/i.test(e.message);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const leggi = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const scrivi = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const giorno = (d, anno = true) => { if (!d) return ''; const [a, m, g] = d.split('-').map(Number); return (g ? g + ' ' : '') + (m ? MESI[m - 1].slice(0, 3) : '') + (anno || !m ? ' ' + a : ''); };
const num = n => n.toLocaleString('it-IT', { useGrouping: 'always' });
const plur = (n, uno, piu) => num(n) + ' ' + (n === 1 ? uno : piu);
let timerAvviso;
function avvisa(testo, annulla) {
  const a = $('#avviso'); a.textContent = testo; a.classList.add('su');
  if (annulla) { const b = document.createElement('button'); b.textContent = 'Annulla'; b.onclick = () => { annulla(); a.classList.remove('su'); }; a.append(b); }
  clearTimeout(timerAvviso); timerAvviso = setTimeout(() => a.classList.remove('su'), 5000);
}

/* ---------- dati ----------
   libri:   { id: {id,titolo,autori,data,editore,pagine,isbn,lingua,cop,foto?,u} }   id: g… Google, o… Open Library, m… aggiunto a mano
   letture: { chiave: {id, stato:"lettura"|"letto", inizio, fine, pag, u, x?} }       x = cancellata */
let conf = leggi('letti.conf', {});
let dati = leggi('letti.dati', { libri: {}, letture: {} });
let catalogo = leggi('letti.catalogo', null);
let sporco = leggi('letti.sporco', false), erroreSync = '';
let google = conf.google ? creaGoogle(conf.google) : null;

const letture = stato => Object.entries(dati.letture).filter(([, l]) => !l.x && (!stato || l.stato === stato)).map(([k, l]) => ({ k, ...l }));
const recenti = (a, b) => (b.fine || '').localeCompare(a.fine || '') || b.u - a.u;
function salva() {
  sporco = true; scrivi('letti.sporco', true);
  if (!scrivi('letti.dati', dati)) avvisa('La memoria del telefono è piena: questa modifica potrebbe andare persa');
  clearTimeout(salva.t); salva.t = setTimeout(sincronizza, 2000);
}
const mettiLibro = ({ trama, sotto, ...l }) => { dati.libri[l.id] = { ...dati.libri[l.id], ...l, u: Date.now() }; };
const mettiLettura = (k, l) => { dati.letture[k] = { ...l, u: Date.now() }; delete dati.letture[k].k; };
const togliLettura = k => { dati.letture[k] = { ...dati.letture[k], x: 1, u: Date.now() }; };
function unisci(a, b) {
  const f = { libri: { ...a.libri }, letture: { ...a.letture } };
  for (const g of ['libri', 'letture']) for (const [k, v] of Object.entries(b[g] || {}))
    if (!f[g][k] || (v.u || 0) > (f[g][k].u || 0)) f[g][k] = v;
  return f;
}

/* ---------- GitHub: repository privato con i dati ---------- */
const collegato = () => conf.token && conf.repo;
const urlGh = f => `https://api.github.com/repos/${conf.repo.split('/').map(encodeURIComponent).join('/')}/contents/${f}`;
const testate = extra => ({ Authorization: 'Bearer ' + conf.token, 'X-GitHub-Api-Version': '2022-11-28', ...extra });
async function shaBlob(b) {
  const h = new TextEncoder().encode(`blob ${b.length}\0`), t = new Uint8Array(h.length + b.length); t.set(h); t.set(b, h.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', t))].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function ghLeggi(f) {
  const r = await fetch(urlGh(f), { cache: 'no-store', headers: testate({ Accept: 'application/vnd.github.raw+json' }) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(r.status === 401 ? 'Il token GitHub non è valido o è scaduto' : 'GitHub non risponde (errore ' + r.status + ')');
  const b = new Uint8Array(await r.arrayBuffer());
  return { sha: await shaBlob(b), json: JSON.parse(new TextDecoder().decode(b)) };
}
async function ghScrivi(f, json, sha, messaggio) {
  const b = new TextEncoder().encode(JSON.stringify(json, null, 1)); let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  const r = await fetch(urlGh(f), { method: 'PUT', headers: testate({ Accept: 'application/vnd.github+json' }), body: JSON.stringify({ message: messaggio, content: btoa(s), ...(sha ? { sha } : {}) }) });
  if (r.ok) return true;
  if (r.status === 409 || r.status === 422) return false; // scritto nel frattempo da un altro dispositivo
  throw new Error(r.status === 403 || r.status === 404 ? 'Il token non può scrivere nel repository' : 'Salvataggio su GitHub non riuscito (errore ' + r.status + ')');
}
let inCorso = null;
function sincronizza() {
  if (!collegato()) return Promise.resolve();
  return inCorso ??= (async () => {
    try {
      for (let prova = 0; ; prova++) {
        const remoto = await ghLeggi('letti.json');
        const prima = JSON.stringify(dati);
        if (remoto) dati = unisci(dati, remoto.json);
        const cambiato = JSON.stringify(dati) !== prima;
        if (cambiato) scrivi('letti.dati', dati);
        if (cambiato && !document.activeElement?.matches('input')) disegna(true);
        if (!sporco && remoto) break;
        const inviato = JSON.stringify(dati);
        if (await ghScrivi('letti.json', dati, remoto?.sha, 'Aggiorna le letture')) {
          if (JSON.stringify(dati) === inviato) { sporco = false; scrivi('letti.sporco', false); } else salva();
          break;
        }
        if (prova >= 4) throw new Error('GitHub è occupato, riprovo più tardi');
      }
      erroreSync = '';
    } catch (e) { erroreSync = senzaRete(e) ? 'Sei offline: salverò su GitHub appena torna la rete' : e.message; }
    finally { inCorso = null; $('.ico.imp')?.classList.toggle('male', !!erroreSync); }
  })();
}

/* ---------- novità ---------- */
let catInCorso = null;
function caricaNovita() {
  return catInCorso ??= (async () => {
    try {
      if (collegato()) { const r = await ghLeggi('catalogo.json').catch(() => null); if (r && (!catalogo || r.json.aggiornato > catalogo.aggiornato)) catalogo = r.json; }
      if ((!catalogo || !catalogo.autori && letture().length || Date.now() - Date.parse(catalogo.aggiornato) > 8 * 864e5) && google) catalogo = await creaNovita(google, dati);
      if (catalogo) scrivi('letti.catalogo', catalogo);
    } finally { catInCorso = null; }
  })();
}

/* ---------- pezzi di interfaccia ---------- */
const INGR = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.200 2.200M16.200 16.200l2.200 2.200M18.400 5.600l-2.200 2.200M7.800 16.200l-2.200 2.200"/></svg>';
const TELE = ['#7a3b2e', '#2f5d62', '#59462f', '#7b6a2f', '#4a3d5c', '#37593f', '#8a5a2b', '#33476b'];
const tela = s => TELE[[...s].reduce((t, c) => (t * 31 + c.charCodeAt(0)) >>> 0, 7) % TELE.length];
const isbn13 = s => { if (s.length !== 10) return s; const b = '978' + s.slice(0, 9); return b + (10 - [...b].reduce((t, c, i) => t + c * (i % 2 ? 3 : 1), 0) % 10) % 10; };
function indirizzi(l) {
  const u = [];
  if (l.foto) u.push(l.foto);
  if (l.id[0] === 'g' && l.cop) { const b = `https://books.google.com/books/content?id=${encodeURIComponent(l.id.slice(1))}&printsec=frontcover&img=1&zoom=1`; u.push(b + '&fife=w400', b); }
  if (l.id[0] === 'o' && l.cop) u.push(`https://covers.openlibrary.org/b/id/${+l.cop}-L.jpg`);
  if (l.isbn) u.push(`https://covers.openlibrary.org/b/isbn/${encodeURIComponent(l.isbn)}-L.jpg?default=false`, `https://www.ibs.it/images/${isbn13(l.isbn)}_0_536_0_75.jpg`);
  return u;
}
const autori = l => l.autori.join(', ') || 'Autore sconosciuto';
const cop = l => { const [a, ...altri] = indirizzi(l); return `<span class="cop" style="--tela:${tela(l.titolo)}"><span>${esc(l.titolo)}<small>${esc(l.autori[0] || '')}</small></span>${a ? `<img src="${esc(a)}" data-altri="${esc(altri.join(' '))}" alt="" loading="lazy">` : ''}</span>`; };
const prossimaCop = i => { const [a, ...altri] = i.dataset.altri.split(' ').filter(Boolean); if (a) { i.dataset.altri = altri.join(' '); i.src = a; } else i.remove(); };
document.addEventListener('error', ev => { if (ev.target.matches?.('.cop img')) prossimaCop(ev.target); }, true);
// quando IBS non ha la copertina manda un segnaposto quadrato
document.addEventListener('load', ev => { const i = ev.target; if (i.matches?.('.cop img') && i.src.startsWith('https://www.ibs.it/') && i.naturalWidth === i.naturalHeight) prossimaCop(i); }, true);
const testa = (h, n = '') => `<header class="testa"><div><h1>${h}</h1>${n ? `<p class="tenue">${n}</p>` : ''}</div><a class="ico imp ${erroreSync ? 'male' : ''}" href="#impostazioni" aria-label="Impostazioni">${INGR}</a></header>`;
const vuoto = (t, extra = '') => `<div class="vuoto"><p>${t}</p>${extra}</div>`;
const seg = (az, voci, scelta) => `<div class="seg">${voci.map(([v, n]) => `<button data-az="${az}" data-v="${v}" aria-pressed="${v === scelta}">${n}</button>`).join('')}</div>`;
const link = l => '#libro-' + encodeURIComponent(l.id);
const stato = id => { const l = letture().filter(l => l.id === id); return l.some(x => x.stato === 'lettura') ? 'In lettura' : l.length ? 'Letto' : ''; };
const riga = (l, sotto) => `<a href="${link(l)}">${cop(l)}<span><span class="t">${esc(l.titolo)}</span>di ${esc(autori(l))}<br><span class="tenue">${esc(sotto)}</span>${stato(l.id) ? `<br><span class="et">${stato(l.id)}</span>` : ''}</span></a>`;
const dettagli = l => [l.data.slice(0, 4), l.editore, l.pagine ? l.pagine + ' pagine' : ''].filter(Boolean).join(' · ');
const datoLibro = id => dati.libri[id] || { id, titolo: 'Libro', autori: [], data: '', pagine: 0 };
let quando = 'oggi', dataLibera = isoData();
const dataScelta = () => quando === 'oggi' ? isoData() : quando === 'ieri' ? traGiorni(-1) : quando === 'altra' ? dataLibera : null;
const sceltaData = () => seg('quando', [['oggi', 'Oggi'], ['ieri', 'Ieri'], ['altra', 'Altro giorno'], ['mai', 'Non ricordo']], quando) + (quando === 'altra' ? `<input type="date" id="dataLibera" aria-label="Giorno" max="${isoData()}" value="${dataLibera}">` : '');

/* ---------- viste ---------- */
const st = { q: '', gruppi: [], cercato: false, avviso: '', anno: null };
const V = {
  libreria() {
    const ora = letture('lettura').sort((a, b) => b.u - a.u), l = letture('letto').sort(recenti), anni = new Map();
    for (const x of l) { const a = x.fine?.slice(0, 4) || ''; anni.has(a) ? anni.get(a).push(x) : anni.set(a, [x]); }
    if (!ora.length && !l.length) return testa('La mia libreria') + vuoto('Lo scaffale è ancora vuoto. Cerca il libro che stai leggendo, o l’ultimo che hai finito.', '<a class="bott primo" href="#cerca">Cerca un libro</a>');
    return testa('La mia libreria', plur(l.length, 'libro letto', 'libri letti')) +
      (ora.length ? `<h2>In lettura</h2>${ora.map(x => { const b = datoLibro(x.id), p = b.pagine ? Math.min(100, Math.round((x.pag || 0) / b.pagine * 100)) : 0; return `<a class="foglio ora" href="${link(b)}">${cop(b)}<span><span class="t">${esc(b.titolo)}</span>di ${esc(autori(b))}${b.pagine ? `<div class="avanza"><i style="width:${p}%"></i></div><span class="tenue">Pagina ${x.pag || 0} di ${b.pagine}, ${p}%</span>` : ''}${x.inizio ? `<br><span class="tenue">Iniziato il ${giorno(x.inizio)}</span>` : ''}</span></a>`; }).join('')}` : '') +
      [...anni].map(([a, g]) => `<h2>${a ? 'Letti nel ' + a : 'Letti, senza data'}<span>${g.length}</span></h2><div class="griglia">${g.map(x => { const b = datoLibro(x.id); return `<a href="${link(b)}">${cop(b)}<span class="t">${esc(b.titolo)}</span><span class="tenue">${giorno(x.fine, false)}</span></a>`; }).join('')}</div>`).join('');
  },
  cerca() {
    setTimeout(mostraRisultati, 0);
    return testa('Cerca') + `<input id="q" type="search" placeholder="Titolo, autore o ISBN" aria-label="Titolo, autore o ISBN" autocomplete="off" value="${esc(st.q)}"><div id="ris"></div>`;
  },
  novita() {
    const n = catalogo?.novita || [];
    if (!catalogo) caricaNovita().then(() => rotta() === 'novita' && disegna(true)).catch(e => { const p = $('#attesa'); if (p) p.textContent = senzaRete(e) ? 'Connessione assente' : e.message; });
    return testa('Novità dai tuoi autori', catalogo ? 'Aggiornate il ' + giorno(isoData(new Date(catalogo.aggiornato))) : '') +
      (catalogo ? n.length ? `<div class="lista">${n.map(l => riga(l, [l.data.length > 4 ? giorno(l.data) : l.data, l.editore].filter(Boolean).join(' · '))).join('')}</div>` : vuoto(catalogo.autori ? 'Nessuna uscita recente degli autori che hai letto.' : 'Segna qualche libro: ogni lunedì cerco le nuove uscite dei suoi autori.') : '<p class="tenue" id="attesa">Cerco le uscite…</p>');
  },
  numeri() {
    const l = letture('letto'), oggi = isoData(), ora = +oggi.slice(0, 4), mese = oggi.slice(0, 7), nm = MESI[+mese.slice(5) - 1];
    const anni = [...new Set([ora, ...l.filter(x => x.fine).map(x => +x.fine.slice(0, 4))])].sort((a, b) => b - a), a = anni.includes(st.anno) ? st.anno : ora;
    const di = k => l.filter(x => x.fine?.startsWith(k)), pag = v => v.reduce((t, x) => t + (dati.libri[x.id]?.pagine || 0), 0);
    const mesi = MESI.map((_, i) => di(`${a}-${String(i + 1).padStart(2, '0')}`));
    const barre = (v, c) => { const m = Math.max(1, ...v); return `<div class="barre ${c}">${v.map((n, i) => `<div title="${MESI[i]}: ${n}"><em>${n ? num(n) : ''}</em><i style="height:${n / m * 128}px"></i>${MESI[i].slice(0, 3)}</div>`).join('')}</div>`; };
    const casella = (n, t) => `<div><strong>${num(n)}</strong>${t}</div>`, y = di(a + '-'), senza = l.filter(x => !x.fine).length;
    return testa('Numeri') + `<div class="numeri">${casella(di(mese).length, 'libri a ' + nm)}${casella(di(ora + '-').length, 'libri nel ' + ora)}${casella(pag(di(mese)), 'pagine a ' + nm)}${casella(pag(di(ora + '-')), 'pagine nel ' + ora)}</div>` +
      (anni.length > 1 ? `<div style="margin-top:26px">${seg('anno', anni.map(x => [x, x]), a)}</div>` : '') +
      `<h2>Libri al mese<span>${y.length} nel ${a}</span></h2>${barre(mesi.map(m => m.length), '')}<h2>Pagine al mese<span>${num(pag(y))} nel ${a}</span></h2>${barre(mesi.map(pag), 'p')}` +
      `<h2>Anno per anno</h2><table><thead><tr><th>Anno<th>Libri<th>Pagine</thead><tbody>${anni.map(x => `<tr><td>${x}<td>${di(x + '-').length}<td>${num(pag(di(x + '-')))}`).join('')}<tr><td>Totale<td>${l.length}<td>${num(pag(l))}</tbody></table>` +
      `<p class="tenue" style="margin-top:10px">Le pagine contano nel mese in cui finisci il libro.${senza ? ` Il totale comprende ${plur(senza, 'libro', 'libri')} senza data.` : ''}</p>`;
  },
  manuale() {
    return testa('Aggiungi a mano') + `<form class="modulo" id="aMano"><label>Titolo<input id="mTit" required value="${esc(st.q)}"></label><label>Autore<input id="mAut"></label><div class="campi"><label>Pagine<input id="mPag" type="number" inputmode="numeric" min="1"></label><label>Anno<input id="mAnno" type="number" inputmode="numeric" min="1"></label></div><button class="primo">Continua</button></form>`;
  },
  impostazioni() {
    const u = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] + '/letti-dati' : '';
    return testa('Impostazioni') + `<form class="modulo" id="modulo">
<p>${collegato() ? erroreSync ? '<b>' + esc(erroreSync) + '</b>' : 'Collegato a <b>' + esc(conf.repo) + '</b>. Le letture si salvano lì da sole.' : 'Collega il tuo repository privato: è lì che si salvano le letture.'}</p>
<label>Repository dei dati<input id="repo" autocomplete="off" autocapitalize="none" placeholder="utente/letti-dati" value="${esc(conf.repo || u)}"></label>
<label>Token GitHub<input id="token" type="password" autocomplete="off" placeholder="${conf.token ? 'Già salvato, lascia vuoto per tenerlo' : 'github_pat_…'}"></label>
<label>Chiave Google Books<input id="google" type="password" autocomplete="off" placeholder="${conf.google ? 'Già salvata, lascia vuoto per tenerla' : 'Serve solo sul primo dispositivo'}"></label>
<button class="primo" id="collega">${collegato() ? 'Salva e ricontrolla' : 'Collega'}</button><p id="esito" role="alert"></p></form>
<p class="tenue" style="margin-top:24px">Dati e copertine: Google Books e <a href="https://openlibrary.org" style="text-decoration:underline">Open Library</a>.</p>`;
  }
};

/* ---------- ricerca ---------- */
const noti = new Map(), gruppoDi = new Map();
let giroCerca = 0;
async function cerca() {
  const giro = ++giroCerca, q = st.q.trim();
  if (q.length < 3) { st.gruppi = []; st.cercato = false; return mostraRisultati(); }
  try {
    const r = await cercaLibri(google, q); if (giro !== giroCerca) return;
    st.gruppi = r.gruppi; st.avviso = r.avviso; st.cercato = true;
    for (const g of r.gruppi) for (const l of g) { noti.set(l.id, l); gruppoDi.set(l.id, g); }
    mostraRisultati();
  } catch (e) { if (giro === giroCerca) mostraRisultati(senzaRete(e) ? 'Connessione assente, riprova.' : e.message); }
}
function mostraRisultati(errore) {
  const c = $('#ris'); if (!c) return;
  const mano = '<p style="margin-top:22px"><a class="bott" href="#manuale">Aggiungi a mano</a></p>';
  c.innerHTML = errore ? vuoto(esc(errore)) + mano : !st.cercato ? '' : (st.avviso ? `<p class="tenue" style="margin-top:14px">${esc(st.avviso)}</p>` : '') +
    (st.gruppi.length ? `<div class="lista">${st.gruppi.map(g => riga(g[0], dettagli(g[0]) + (g.length > 1 ? ` · ${g.length} edizioni` : ''))).join('')}</div>` : vuoto('Nessun libro trovato. Prova con l’ISBN che trovi sul retro.')) + mano;
}

/* ---------- scheda ---------- */
let aperto = null;
const testoPuro = h => new DOMParser().parseFromString(h.replace(/<br\s*\/?>|<\/p>/gi, '\n'), 'text/html').body.textContent.trim();
async function schedaLibro(id) {
  let l = dati.libri[id] || noti.get(id) || catalogo?.novita?.find(x => x.id === id), trama = noti.get(id)?.trama || '';
  if (!trama && id[0] === 'g' || !l) try {
    const x = id[0] === 'g' ? daGoogle(await google('volumes/' + encodeURIComponent(id.slice(1)))) : id[0] === 'o' ? (await openLibrary({ q: 'key:/works/' + id.slice(1) }))[0] : null;
    if (x) { noti.set(id, x); trama = x.trama; l = l ? { ...x, ...l } : x; }
  } catch (e) { if (!l) throw e; }
  if (!l) throw new Error('Non trovo più questo libro nel catalogo.');
  return () => {
    l = aperto = dati.libri[id] || l;
    const mie = letture().filter(x => x.id === id), ora = mie.find(x => x.stato === 'lettura'), fatte = mie.filter(x => x.stato === 'letto').sort(recenti), ed = gruppoDi.get(id) || [];
    const data = (x, c, n) => `<label>${n}<input type="date" data-k="${esc(x.k)}" data-c="${c}" max="${isoData()}" value="${x[c] || ''}"></label>`;
    return `<div class="libro"><button class="indietro" data-az="indietro" aria-label="Indietro"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>${cop(l)}<h1>${esc(l.titolo)}</h1><p class="t">${esc(autori(l))}</p><p class="tenue">${esc(dettagli(l))}</p></div>` +
      (ora ? `<div class="foglio pan"><b>Lo stai leggendo</b><div class="campi">${data(ora, 'inizio', 'Iniziato il')}<label>Pagina<input type="number" inputmode="numeric" min="0" id="pag" data-k="${esc(ora.k)}" value="${ora.pag || ''}" placeholder="0"></label></div></div><div class="foglio pan"><b>Quando l’hai finito?</b>${sceltaData()}<button class="primo" data-az="finito" data-k="${esc(ora.k)}">L’ho finito</button><button data-az="togli" data-k="${esc(ora.k)}">Togli da In lettura</button></div>`
        : `<div class="foglio pan"><b>${fatte.length ? 'Lo rileggi?' : 'Aggiungilo alla libreria'}</b>${sceltaData()}<div class="due"><button data-az="inizia">Iniziato</button><button class="primo" data-az="finito">Finito</button></div></div>`) +
      (fatte.length ? `<h2>Le tue letture</h2>${fatte.map(x => `<div class="foglio campi" style="margin-bottom:10px">${data(x, 'inizio', 'Iniziato il')}${data(x, 'fine', 'Finito il')}<button data-az="togli" data-k="${esc(x.k)}">Elimina</button></div>`).join('')}` : '') +
      (trama ? `<h2>Trama</h2><p class="trama">${esc(testoPuro(trama))}</p>` : '') +
      (ed.length > 1 && !mie.length ? `<h2>Edizioni<span>scegli la tua</span></h2><div class="ediz">${ed.map(x => `<a href="${link(x)}" data-ed ${x.id === id ? 'aria-current="true"' : ''}>${cop(x)}${esc([x.editore, x.data.slice(0, 4), x.lingua && x.lingua !== 'it' ? x.lingua : ''].filter(Boolean).join(', ') || 'Edizione')}</a>`).join('')}</div>` : '') +
      (mie.length ? `<h2>Dati del libro</h2><div class="campi"><label>Pagine totali<input type="number" inputmode="numeric" min="1" id="totPag" value="${l.pagine || ''}"></label><label>ISBN<input id="isbn" inputmode="numeric" autocomplete="off" value="${esc(l.isbn)}" placeholder="Sul retro del libro" style="width:190px"></label><label class="bott file">${l.foto ? 'Cambia copertina' : 'Carica una copertina'}<input type="file" id="foto" accept="image/*"></label>${l.foto ? '<button data-az="viaFoto">Togli la tua foto</button>' : ''}</div>` : '');
  };
}

/* ---------- navigazione ---------- */
const rotta = () => decodeURIComponent(location.hash.slice(1)) || 'libreria';
let giroVista = 0, rifai = null, navigato = false;
async function disegna(fermati) {
  const giro = ++giroVista; let r = rotta();
  if (!google && r !== 'impostazioni') return location.replace('#impostazioni');
  const m = r.match(/^libro-([gom][\w-]+)$/); if (!m && !Object.hasOwn(V, r)) r = 'libreria';
  const vista = $('#vista'), sez = m ? 'libreria' : r === 'manuale' ? 'cerca' : r;
  document.querySelectorAll('nav a').forEach(a => a.hash.slice(1) === sez ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (m) {
    if (!fermati) vista.innerHTML = '<p class="tenue" style="padding-top:40vh;text-align:center">Carico…</p>';
    try { const f = await schedaLibro(m[1]); if (giro !== giroVista) return; rifai = f; vista.innerHTML = f(); }
    catch (e) { if (giro === giroVista) vista.innerHTML = testa('Scheda non disponibile') + vuoto(senzaRete(e) ? 'Connessione assente, riprova.' : esc(e.message), '<button data-az="riprova" style="margin-top:14px">Riprova</button>'); }
  } else { rifai = null; vista.innerHTML = V[r](); }
  if (!fermati) scrollTo(0, 0);
}
const ridisegna = () => rifai ? $('#vista').innerHTML = rifai() : disegna(true);
addEventListener('hashchange', () => { quando = 'oggi'; navigato = true; disegna(); });

/* ---------- azioni ---------- */
const AZ = {
  indietro: () => navigato ? history.back() : location.replace('#libreria'),
  riprova: () => disegna(),
  quando: b => { quando = b.dataset.v; ridisegna(); },
  anno: b => { st.anno = +b.dataset.v; disegna(true); },
  inizia() {
    const k = aperto.id + '-' + Date.now().toString(36); mettiLibro(aperto);
    mettiLettura(k, { id: aperto.id, stato: 'lettura', inizio: dataScelta(), fine: null, pag: 0 }); salva(); quando = 'oggi'; ridisegna(); scrollTo(0, 0);
    avvisa('Aggiunto a In lettura', () => { togliLettura(k); salva(); ridisegna(); });
  },
  finito(b) {
    const k = b.dataset.k || aperto.id + '-' + Date.now().toString(36), v = b.dataset.k && dati.letture[k], d = dataScelta();
    if (v?.inizio && d && d < v.inizio) return avvisa('La fine viene prima dell’inizio: controlla le date');
    mettiLibro(aperto); mettiLettura(k, { inizio: null, ...v, id: aperto.id, stato: 'letto', fine: d }); salva(); quando = 'oggi'; ridisegna(); scrollTo(0, 0);
    avvisa(d ? 'Finito il ' + giorno(d) : 'Segnato come letto', () => { v ? mettiLettura(k, v) : togliLettura(k); salva(); ridisegna(); });
  },
  togli(b) { const k = b.dataset.k, v = dati.letture[k]; togliLettura(k); salva(); ridisegna(); avvisa('Lettura eliminata', () => { mettiLettura(k, v); salva(); ridisegna(); }); },
  viaFoto() { const { foto, ...l } = dati.libri[aperto.id]; dati.libri[l.id] = { ...l, u: Date.now() }; salva(); ridisegna(); }
};
document.addEventListener('click', ev => {
  const e = ev.target.closest('[data-ed]'); if (e) { ev.preventDefault(); return location.replace(e.hash); }
  const b = ev.target.closest('[data-az]'); if (b) AZ[b.dataset.az](b);
});
let timerCerca;
document.addEventListener('input', ev => { if (ev.target.id === 'q') { st.q = ev.target.value; clearTimeout(timerCerca); timerCerca = setTimeout(cerca, 600); } });
async function riduci(file) {
  const i = new Image(), u = URL.createObjectURL(file);
  try { i.src = u; await i.decode(); const s = Math.min(1, 320 / i.naturalWidth), c = document.createElement('canvas'); c.width = i.naturalWidth * s; c.height = i.naturalHeight * s; c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', .78); }
  finally { URL.revokeObjectURL(u); }
}
document.addEventListener('change', async ev => {
  const t = ev.target;
  if (t.id === 'foto') { if (!t.files[0]) return; const id = aperto.id; try { const foto = await riduci(t.files[0]); mettiLibro({ ...dati.libri[id], foto }); salva(); ridisegna(); avvisa('Copertina salvata'); } catch { avvisa('Non riesco a leggere questa immagine'); } return; }
  if (t.id === 'isbn') {
    const n = t.value.replace(/[\s-]/g, '').toUpperCase();
    if (n && !/^(97[89]\d{10}|\d{9}[\dX])$/.test(n)) return avvisa('L’ISBN ha 10 o 13 cifre: ricontrollalo');
    mettiLibro({ ...dati.libri[aperto.id], isbn: n }); salva(); ridisegna(); avvisa('ISBN salvato'); return;
  }
  if (t.id === 'totPag') { mettiLibro({ ...dati.libri[aperto.id], pagine: Math.max(0, Math.floor(+t.value) || 0) }); salva(); ridisegna(); return; }
  if (t.id === 'pag') { const p = Math.max(0, Math.floor(+t.value) || 0), l = dati.letture[t.dataset.k]; mettiLettura(t.dataset.k, { ...l, pag: aperto.pagine ? Math.min(p, aperto.pagine) : p }); salva(); ridisegna(); avvisa('Pagina salvata'); return; }
  if (t.type !== 'date') return;
  if (t.value > isoData()) { avvisa('Scegli un giorno non futuro'); return ridisegna(); }
  if (t.id === 'dataLibera') { if (t.value) dataLibera = t.value; return; }
  const n = { ...dati.letture[t.dataset.k], [t.dataset.c]: t.value || null };
  if (n.inizio && n.fine && n.fine < n.inizio) { avvisa('La fine viene prima dell’inizio'); return ridisegna(); }
  mettiLettura(t.dataset.k, n); salva(); avvisa('Data aggiornata');
});
document.addEventListener('submit', async ev => {
  ev.preventDefault();
  if (ev.target.id === 'aMano') {
    const l = { id: 'm' + Date.now().toString(36), titolo: $('#mTit').value.trim(), autori: $('#mAut').value.split(',').map(x => x.trim()).filter(Boolean), data: $('#mAnno').value, editore: '', pagine: +$('#mPag').value || 0, isbn: '', lingua: '', cop: 0 };
    if (!l.titolo) return; noti.set(l.id, l); return location.replace(link(l));
  }
  if (ev.target.id === 'q' || ev.target.id !== 'modulo') return;
  const esito = $('#esito'), b = $('#collega'), vecchia = conf; b.disabled = true; esito.textContent = 'Controllo…';
  try {
    conf = { repo: $('#repo').value.trim().replace(/^https:\/\/github\.com\/|\/$|\.git$/g, ''), token: $('#token').value.trim() || conf.token, google: $('#google').value.trim() || conf.google };
    if (!/^[\w.-]+\/[\w.-]+$/.test(conf.repo)) throw new Error('Scrivi il repository come utente/nome');
    if (!conf.token) throw new Error('Manca il token GitHub');
    const r = await fetch('https://api.github.com/repos/' + conf.repo, { cache: 'no-store', headers: testate() });
    if (!r.ok) throw new Error(r.status === 401 ? 'Il token GitHub non è valido' : 'Il token non vede questo repository');
    if (!(await r.json()).private) throw new Error('Questo repository è pubblico: rendilo privato prima di collegarlo');
    const c = await ghLeggi('config.json'); conf.google ||= c?.json.google;
    if (!conf.google) throw new Error('Manca la chiave Google Books');
    const nuovo = creaGoogle(conf.google); await nuovo('volumes', { q: 'calvino', maxResults: 1 });
    if (c?.json.google !== conf.google && !await ghScrivi('config.json', { google: conf.google }, c?.sha, 'Imposta il catalogo')) throw new Error('GitHub era occupato, riprova');
    google = nuovo; scrivi('letti.conf', conf); await sincronizza();
    if (erroreSync) throw new Error(erroreSync);
    avvisa('Tutto collegato'); vecchia.token ? disegna() : location.hash = letture().length ? '#libreria' : '#cerca';
  } catch (e) { conf = vecchia; esito.textContent = senzaRete(e) ? 'Connessione assente, riprova' : e.message; b.disabled = false; }
});
addEventListener('online', sincronizza);
document.addEventListener('visibilitychange', () => { if (!document.hidden || sporco) sincronizza(); });

disegna();
if (google) sincronizza().then(caricaNovita).then(() => rotta() === 'novita' && disegna(true)).catch(() => {});
