// Ricerca libri su Google Books e Open Library. Lo stesso file è usato dall'app e dall'aggiornamento settimanale.
const pausa = ms => new Promise(f => setTimeout(f, ms));
export const isoData = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
export const traGiorni = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoData(d); };
export const norma = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function creaGoogle(chiave) {
  return async (percorso, parametri = {}) => {
    const u = new URL('https://www.googleapis.com/books/v1/' + percorso);
    u.search = new URLSearchParams({ country: 'IT', ...parametri, key: chiave });
    for (let prova = 0; ; prova++) {
      const r = await fetch(u);
      if (r.ok) return r.json();
      if (r.status >= 500 && prova < 3) { await pausa(600 * 2 ** prova); continue; }
      const corpo = await r.text();
      const e = new Error(/API_KEY_INVALID|API key not valid/i.test(corpo) ? 'La chiave Google Books non è valida'
        : r.status === 403 ? 'La chiave Google non è abilitata per Books API' : r.status === 429 ? 'Hai finito le ricerche Google di oggi' : 'Google Books non risponde (errore ' + r.status + ')');
      e.stato = r.status; throw e;
    }
  };
}
export function daGoogle(v) {
  const i = v.volumeInfo || {}, isbn = t => i.industryIdentifiers?.find(x => x.type === t)?.identifier;
  return { id: 'g' + v.id, titolo: i.title || '', sotto: i.subtitle || '', autori: i.authors || [], data: i.publishedDate || '', editore: i.publisher || '',
    pagine: i.pageCount || 0, isbn: isbn('ISBN_13') || isbn('ISBN_10') || '', lingua: i.language || '', cop: i.imageLinks ? 1 : 0, trama: i.description || '' };
}
export async function openLibrary(parametri) {
  const u = new URL('https://openlibrary.org/search.json');
  u.search = new URLSearchParams({ fields: 'key,title,author_name,first_publish_year,number_of_pages_median,cover_i,language', limit: 20, lang: 'it', ...parametri });
  const r = await fetch(u); if (!r.ok) throw new Error('Open Library non risponde (errore ' + r.status + ')');
  return (await r.json()).docs.map(d => ({ id: 'o' + d.key.split('/').pop(), titolo: d.title || '', sotto: '', autori: d.author_name || [], data: d.first_publish_year ? String(d.first_publish_year) : '',
    editore: '', pagine: d.number_of_pages_median || 0, isbn: '', lingua: d.language?.includes('ita') ? 'it' : '', cop: d.cover_i || 0, trama: '' }));
}
const opera = l => norma(l.titolo.split(/[:(]/)[0]) + '|' + norma(l.autori[0]).split(' ').pop();
export function raggruppa(libri) {
  const g = new Map();
  for (const l of libri) if (l.titolo) { const k = opera(l), a = g.get(k); if (!a) g.set(k, [l]); else if (!a.some(x => x.id === l.id)) a.push(l); }
  const voto = l => (l.lingua === 'it' ? 4 : 0) + (l.cop ? 2 : 0) + (l.pagine ? 1 : 0);
  return [...g.values()].map(e => e.sort((a, b) => voto(b) - voto(a)));
}
export async function cercaLibri(google, testo) {
  const cifre = testo.replace(/[\s-]/g, ''), isbn = /^(97[89]\d{10}|\d{9}[\dXx])$/.test(cifre) ? cifre : '';
  const q = isbn ? 'isbn:' + isbn : testo, g = p => google('volumes', { q, maxResults: 20, printType: 'books', ...p }).then(r => (r.items || []).map(daGoogle));
  const r = await Promise.allSettled([g({ langRestrict: 'it' }), g({}), openLibrary(isbn ? { q: 'isbn:' + isbn } : { q: testo })]);
  if (r.every(x => x.status === 'rejected')) throw r[0].reason;
  const l = r.flatMap(x => x.value || []);
  return { gruppi: raggruppa(l), avviso: r[1].status === 'rejected' ? r[1].reason.message + '. Mostro solo Open Library.' : '' };
}
// Uscite recenti in italiano degli autori già letti.
export async function creaNovita(google, dati) {
  const libri = Object.values(dati?.libri || {}), attivi = new Set(Object.values(dati?.letture || {}).filter(l => !l.x).map(l => l.id));
  const miei = libri.filter(l => attivi.has(l.id)), ho = new Set(miei.map(opera));
  const autori = [...new Map(miei.sort((a, b) => b.u - a.u).filter(l => l.autori[0]).map(l => [norma(l.autori[0]), l.autori[0]])).values()].slice(0, 60);
  const da = String(new Date().getFullYear() - 1), trovati = [];
  for (const a of autori) {
    const r = await google('volumes', { q: `inauthor:"${a}"`, langRestrict: 'it', orderBy: 'newest', maxResults: 20, printType: 'books' });
    trovati.push(...(r.items || []).map(daGoogle).filter(l => l.data >= da && l.autori.some(x => norma(x) === norma(a)) && !ho.has(opera(l))));
    await pausa(250);
  }
  return { aggiornato: new Date().toISOString(), autori: autori.length, novita: raggruppa(trovati).map(e => ({ ...e[0], trama: '' })).sort((a, b) => b.data.localeCompare(a.data)).slice(0, 80) };
}
