/* Számla feldolgozás: szövegkinyerés (PDF / kép) + adatok felismerése.
   Minden a böngészőben fut, a számla nem hagyja el az eszközt. */
(function (root) {
  'use strict';

  /* ---------- segédek ---------- */
  function fold(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }

  // "1 234 567,50" | "1.234.567" | "1,234,567.50" | "127000" -> szám
  function toNum(s) {
    var t = String(s).replace(/[\s\u00a0]/g, '');
    if (!/^-?\d[\d.,]*$/.test(t)) return NaN;
    var lastC = t.lastIndexOf(','), lastD = t.lastIndexOf('.');
    var dec = Math.max(lastC, lastD);
    if (dec === -1) return Number(t);
    var frac = t.slice(dec + 1);
    // 1-2 számjegy a végén -> tizedes; 3 számjegy -> ezres tagolás
    if (frac.length === 3 && /^\d{3}$/.test(frac)) return Number(t.replace(/[.,]/g, ''));
    if (frac.length > 3 || frac.length === 0) return NaN;
    return Number(t.slice(0, dec).replace(/[.,]/g, '') + '.' + frac);
  }

  // Egy sorból az összes lehetséges számérték (a szóközös ezres tagolás miatt több értelmezés is lehet;
  // az összegeket később számtanilag ellenőrizzük, ezért a felesleges jelöltek nem ártanak).
  function numbersIn(line) {
    var toks = String(line).split(/\s+/).map(function (t) { return t.replace(/[^\d.,\-]/g, '').replace(/^[.,\-]+|[.,\-]+$/g, ''); }).filter(function (t) { return /\d/.test(t); });
    var out = [];
    for (var i = 0; i < toks.length; i++) {
      var v = toNum(toks[i]);
      if (isFinite(v)) out.push(v);
      if (/^\d{1,3}$/.test(toks[i])) {
        var acc = toks[i];
        for (var j = i + 1; j < toks.length; j++) {
          if (/^\d{3}$/.test(toks[j])) acc += toks[j];
          else if (/^\d{3}[.,]\d{1,2}$/.test(toks[j])) { acc += toks[j]; var w = toNum(acc); if (isFinite(w)) out.push(w); break; }
          else break;
          var u = toNum(acc); if (isFinite(u)) out.push(u);
        }
      }
    }
    return out;
  }

  /* ---------- dátum ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function findDate(text, labels) {
    var lines = text.split('\n');
    var dre = /(20\d{2})\s*[.\-\/]\s*(1[0-2]|0?[1-9])\s*[.\-\/]\s*(3[01]|[12]\d|0?[1-9])/;
    for (var i = 0; i < lines.length; i++) {
      var f = fold(lines[i]);
      if (labels.some(function (l) { return f.indexOf(l) !== -1; })) {
        var chunk = lines[i] + ' ' + (lines[i + 1] || '');
        var m = dre.exec(chunk);
        if (m) return m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]);
      }
    }
    return '';
  }
  function anyDate(text) {
    var m = /(20\d{2})\s*[.\-\/]\s*(1[0-2]|0?[1-9])\s*[.\-\/]\s*(3[01]|[12]\d|0?[1-9])/.exec(text);
    return m ? m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]) : '';
  }

  /* ---------- összegek ---------- */
  var RATES = [0, 5, 18, 27];

  function findAmounts(text) {
    var lines = text.split('\n');
    var all = [];
    lines.forEach(function (l) { numbersIn(l).forEach(function (v) { if (v >= 100) all.push(v); }); });
    var uniqAll = all.filter(function (v, i) { return all.indexOf(v) === i; });
    var best = null;
    // (nettó, áfa, bruttó) hármas keresése: nettó + áfa = bruttó, az áfa a nettó 5/18/27 %-a.
    // A bruttó megléte kötelező, az áfa megléte erősíti a találatot.
    uniqAll.forEach(function (net) {
      RATES.forEach(function (rate) {
        if (!rate) return;
        var vat = Math.round(net * rate) / 100;
        var gross = Math.round((net + vat) * 100) / 100;
        var okGross = uniqAll.some(function (x) { return Math.abs(x - gross) <= 1.01; });
        if (!okGross) return;
        var okVat = uniqAll.some(function (x) { return Math.abs(x - vat) <= 1.01; });
        var score = okVat ? 2 : 1;
        if (!best || score > best.score || (score === best.score && gross > best.gross)) best = { net: net, vat: vat, gross: gross, rate: rate, score: score };
      });
    });
    if (best) return best;
    // Áfamentes számla (AAM stb.): csak kifejezett jelzésre
    if (/(alanyi\s+ado\s*mentes|\baam\b|\bafa\s*0\s*%|0\s*%\s*afa|adomentes)/.test(fold(text)) && uniqAll.length) {
      var top = Math.max.apply(null, uniqAll);
      return { net: top, vat: 0, gross: top, rate: 0 };
    }

    // Tartalék: címkék alapján
    function afterLabel(re) {
      for (var i = 0; i < lines.length; i++) {
        if (re.test(fold(lines[i]))) {
          var ns = numbersIn(lines[i]).filter(function (v) { return v >= 1; });
          if (!ns.length && lines[i + 1]) ns = numbersIn(lines[i + 1]);
          if (ns.length) return ns[ns.length - 1];
        }
      }
      return null;
    }
    var gross = afterLabel(/fizetendo|vegosszeg|brutto\s*(ertek|osszeg|vegosszeg)?|osszesen\s*brutto|brutto\s*osszesen/);
    var net = afterLabel(/netto\s*(ertek|osszeg|vegosszeg)?|osszesen\s*netto|netto\s*osszesen/);
    if (net == null && gross == null) return null;
    var vat = null, rate = null;
    if (net != null && gross != null && gross >= net) { vat = Math.round((gross - net) * 100) / 100; rate = net ? Math.round(vat / net * 100) : 0; }
    return { net: net, vat: vat, gross: gross, rate: rate };
  }

  /* ---------- kategória ---------- */
  var CATS = [
    ['Gyártás / kihelyezés', 'gyartas', ['gyartas', 'nyomda', 'nyomtat', 'matrica', 'kihelyez', 'felragaszt', 'ragaszt', 'szerel', 'plakat', 'molino', 'print', 'install', 'tabla', 'kivitelez', 'lemez', 'folia', 'gravir', 'dekor']],
    ['Média bérlés', 'media', ['berleti dij', 'berlet', 'hirdetesi felulet', 'mediahely', 'billboard', 'citylight', 'reklamfelulet', 'felulet', 'jcdecaux', 'megjelenes', 'media', 'plakatfelulet', 'kihelyezesi dij', 'kozterulet']],
    ['Produkció', 'produkcio', ['forgat', 'studio', 'foto', 'video', 'vagas', 'utomunka', 'rendezes', 'szineszt', 'produkcio', 'grafika', 'tervezes', 'design', 'kreativ', 'szinkron', 'zene', 'animacio', 'szovegiras', 'koncepcio']],
    ['Influenszer / ajándék', 'influ', ['influenszer', 'influencer', 'ajandek', 'kreator', 'tartalomgyartas', 'szponzor', 'kupon', 'voucher', 'ajandekkartya']],
    ['Online hirdetés', 'online', ['google ads', 'adwords', 'meta ads', 'facebook', 'instagram', 'tiktok', 'ppc', 'programmatic', 'online hirdet', 'display', 'kampanykezeles', 'youtube', 'seo']]
  ];
  function classify(text) {
    var f = fold(text), best = null, bestScore = 0, hits = [];
    CATS.forEach(function (c) {
      var score = 0, h = [];
      c[2].forEach(function (k) {
        var idx = f.indexOf(k), cnt = 0;
        while (idx !== -1) { cnt++; idx = f.indexOf(k, idx + k.length); if (cnt > 5) break; }
        if (cnt) { score += Math.min(cnt, 3) * (k.length > 6 ? 2 : 1); h.push(k); }
      });
      if (score > bestScore) { bestScore = score; best = c; hits = h; }
    });
    return { type: best ? best[0] : 'Egyéb', hits: hits, score: bestScore };
  }

  /* ---------- szállító, számlaszám, tételnév ---------- */
  var NOISE = /(szamla|adoszam|bankszamla|iban|swift|fizetesi|kelt|elado|vevo|szallito|cim|telefon|email|e-mail|www\.|http|oldal|masolat|eredeti|teljesites|esedekes|penznem|afa|netto|brutto|osszesen|fizetendo|megnevezes|mennyiseg|egysegar|ertek|kozlemeny|ugyintezo|nyilvantartas|cegjegyzek|keszitette|vegosszeg|kerekites|rendelesszam|szerzodes|\d{8}-\d-\d{2})/;

  function findSupplier(text) {
    var lines = text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    var co = /([A-ZÁÉÍÓÖŐÚÜŰ0-9][^\n,;|]{1,60}?\s(?:Kft|Zrt|Bt|Nyrt|Kkt|Limited|Ltd|Inc|GmbH|LLC|Egyéni vállalkozó|E\.V\.)\.?)/;
    var isBuyer = function (s) { return /simon/i.test(s); };
    // 1) "Eladó"/"Szállító" címke utáni sor
    for (var i = 0; i < lines.length; i++) {
      if (/^(elad[óo]|sz[áa]ll[ií]t[óo]|kibocs[áa]jt[óo])(?=[\s:]|$)/i.test(lines[i])) {
        var chunk = [lines[i].replace(/^(elad[óo]|sz[áa]ll[ií]t[óo]|kibocs[áa]jt[óo])\s*:?\s*/i, ''), lines[i + 1] || '', lines[i + 2] || ''];
        for (var j = 0; j < chunk.length; j++) { var m = co.exec(chunk[j]); if (m && !isBuyer(m[1])) return m[1].trim(); }
        var first = chunk[0].trim() || chunk[1].trim();
        if (first && first.length < 60 && !isBuyer(first)) return first;
      }
    }
    // 2) az első cégforma-találat, ami nem a vevő
    for (var k = 0; k < lines.length; k++) { var mm = co.exec(lines[k]); if (mm && !isBuyer(mm[1])) return mm[1].trim(); }
    return '';
  }

  function findInvoiceNo(text) {
    var re = /(?:sz[áa]mla\s*(?:sz[áa]ma|sorsz[áa]ma|azonos[íi]t[óo]ja)?|invoice\s*(?:no|number)?|sz[áa]mlasz[áa]m)\s*[:.\-]?\s*([A-Z0-9][A-Za-z0-9\-\/_.]{3,24})/gi, m;
    while ((m = re.exec(text))) { if (/\d/.test(m[1])) return m[1].replace(/[.,;]+$/, ''); }
    var m2 = /\b([A-Z]{1,6}[-\/]?\d{4,}[-\/]?\d*)\b/.exec(text);
    return m2 ? m2[1] : '';
  }

  function shortCompany(s) {
    return String(s || '').replace(/\b(Kft|Zrt|Bt|Nyrt|Kkt|Limited|Ltd|Inc|GmbH|LLC)\.?/gi, '').replace(/\s+/g, ' ').replace(/[.,\s]+$/, '').trim();
  }

  function fmt(n) { return Number(n).toLocaleString('hu-HU', { maximumFractionDigits: 2 }); }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  // A tétel-sorokból rövid, érthető név
  function findItemName(text, supplier) {
    var lines = text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    var start = 0;
    for (var i = 0; i < lines.length; i++) { if (/^(megnevezes|tetel|termek|szolgaltatas)\b/.test(fold(lines[i]))) { start = i + 1; break; } }
    var supF = fold(supplier).slice(0, 10);
    function clean(l) {
      var t = l.replace(/\s+\d[\d\s.,]*\s*(db|darab|m2|m²|fm|hó|ho|nap|óra|ora|alkalom|szett|%|ft|huf|eur|€)?(\s.*)?$/i, '').replace(/^\d+[.)]?\s+/, '').trim();
      return t.replace(/\s+/g, ' ').replace(/[–\-:;,.]+$/, '');
    }
    function ok(l) {
      var f = fold(l);
      if (NOISE.test(f)) return false;
      if (supF && f.indexOf(supF) !== -1) return false;
      if (/\b(kft|zrt|bt|nyrt|limited|ltd|inc|gmbh)\b/.test(f)) return false;
      return (l.match(/[A-Za-zÁÉÍÓÖŐÚÜŰáéíóöőúüű]/g) || []).length >= 6;
    }
    var name = '';
    // 1) a fejléc utáni, összeget is tartalmazó sor; 2) bármelyik ilyen sor; 3) a fejléc utáni első értelmes sor
    var passes = [
      function (l) { return ok(l) && numbersIn(l).some(function (v) { return v >= 100; }); },
      function (l) { return ok(l); }
    ];
    for (var p = 0; p < passes.length && !name; p++) {
      for (var j = start; j < lines.length; j++) { if (passes[p](lines[j])) { name = clean(lines[j]); if (name.length >= 4) break; name = ''; } }
      if (!name && start) { for (var k = 0; k < start; k++) { if (passes[p](lines[k])) { name = clean(lines[k]); if (name.length >= 4) break; name = ''; } } }
    }
    if (name.length > 48) name = name.slice(0, 48).replace(/\s+\S*$/, '') + '…';
    return cap(name);
  }

  /* ---------- fő feldolgozás ---------- */
  function parse(raw) {
    var text = String(raw || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ');
    var amounts = findAmounts(text);
    var cat = classify(text);
    var supplier = findSupplier(text);
    var invNo = findInvoiceNo(text);
    var perf = findDate(text, ['teljesites', 'teljesitesi datum', 'szolgaltatas datuma', 'teljesites kelte']);
    var issued = findDate(text, ['szamla kelte', 'kiallitas', 'kelt', 'kiallitas datuma', 'szamla kelt']);
    var date = perf || issued || anyDate(text);
    var item = findItemName(text, supplier);
    var cur = /\b(eur|euro)\b|€/i.test(text) && !/\bhuf\b|\bft\b/i.test(text) ? 'EUR' : 'HUF';
    var name = item;
    if (!name) name = cat.type === 'Egyéb' ? 'Számla' : cat.type;
    var sup = shortCompany(supplier);
    if (sup && fold(name).indexOf(fold(sup).slice(0, 8)) === -1 && name.length + sup.length < 56) name = name + ' (' + sup + ')';
    var noteBits = [];
    if (supplier) noteBits.push('Szállító: ' + supplier);
    if (invNo) noteBits.push('Számlaszám: ' + invNo);
    if (amounts && amounts.gross != null && amounts.net != null) noteBits.push('Nettó ' + fmt(amounts.net) + ' / ÁFA ' + (amounts.vat != null ? fmt(amounts.vat) : '?') + (amounts.rate != null ? ' (' + amounts.rate + '%)' : '') + ' / Bruttó ' + fmt(amounts.gross) + ' ' + cur);
    return {
      name: name, item: item, type: cat.type, typeHits: cat.hits, supplier: supplier, invoiceNo: invNo,
      date: date, month: date ? date.slice(0, 7) : '', currency: cur,
      net: amounts ? amounts.net : null, vat: amounts ? amounts.vat : null, gross: amounts ? amounts.gross : null, rate: amounts ? amounts.rate : null,
      note: noteBits.join(' · '), textLength: text.length
    };
  }

  /* ---------- szövegkinyerés a böngészőben ---------- */
  var CDN = {
    pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
    tess: 'https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.1/tesseract.min.js'
  };
  var loading = {};
  function loadScript(url) {
    if (loading[url]) return loading[url];
    loading[url] = new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = url; s.onload = res; s.onerror = function () { delete loading[url]; rej(new Error('A szükséges összetevő nem töltődött be (' + url.split('/')[2] + '). Ellenőrizd az internetkapcsolatot.')); };
      document.head.appendChild(s);
    });
    return loading[url];
  }

  function pageText(content) {
    // sorokba rendezés a függőleges pozíció szerint, sorokon belül balról jobbra
    var rows = [];
    content.items.forEach(function (it) {
      if (!it.str || !it.str.trim()) return;
      var y = Math.round(it.transform[5] / 3), x = it.transform[4];
      var row = rows.find(function (r) { return Math.abs(r.y - y) <= 1; });
      if (!row) { row = { y: y, parts: [] }; rows.push(row); }
      row.parts.push({ x: x, w: it.width || 0, s: it.str });
    });
    rows.sort(function (a, b) { return b.y - a.y; });
    return rows.map(function (r) {
      r.parts.sort(function (a, b) { return a.x - b.x; });
      var out = '', end = null;
      r.parts.forEach(function (p) {
        if (end !== null) out += (p.x - end > 6 ? '  ' : (p.x - end > 0.5 ? ' ' : ''));
        out += p.s; end = p.x + p.w;
      });
      return out;
    }).join('\n');
  }

  async function ocrCanvas(canvas, progress) {
    await loadScript(CDN.tess);
    progress('Szöveg felismerése a képből…');
    var worker = await root.Tesseract.createWorker('hun+eng', 1, {
      logger: function (m) { if (m.status === 'recognizing text') progress('Szöveg felismerése… ' + Math.round((m.progress || 0) * 100) + '%'); }
    });
    try { var r = await worker.recognize(canvas); return r.data.text; } finally { await worker.terminate(); }
  }

  function fileToCanvas(file) {
    return new Promise(function (res, rej) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 2400, k = Math.min(1, max / Math.max(img.width, img.height));
        var c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('A képet nem lehet megnyitni.')); };
      img.src = url;
    });
  }

  async function extract(file, progress) {
    progress = progress || function () {};
    var isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) { return ocrCanvas(await fileToCanvas(file), progress); }
    progress('PDF beolvasása…');
    await loadScript(CDN.pdf);
    var lib = root.pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc = CDN.pdfWorker;
    var doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
    var text = '', pages = Math.min(doc.numPages, 5);
    for (var p = 1; p <= pages; p++) { var pg = await doc.getPage(p); text += pageText(await pg.getTextContent()) + '\n'; }
    if (text.replace(/\s/g, '').length >= 40) return text;
    // szkennelt PDF: első oldal képként -> OCR
    progress('Szkennelt számla, szövegfelismerés…');
    var page = await doc.getPage(1), vp = page.getViewport({ scale: 2.2 });
    var c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return ocrCanvas(c, progress);
  }

  var api = { parse: parse, extract: extract, classify: classify, toNum: toNum };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Invoice = api;
})(typeof window !== 'undefined' ? window : globalThis);
