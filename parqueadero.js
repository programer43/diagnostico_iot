(function(){
'use strict';

/* =====================================================================
   CONSTANTES (aquí se ajusta lo básico)
   ===================================================================== */
const BASE      = 'https://cygnus.uniajc.edu.co/appis/ldispositivo.php';
const SIN_ECO   = 400;   // valor que envía el ESP32 cuando el ultrasónico no recibe eco
const ESCALA    = 200;   // cm que representa la barra de cada tarjeta
const MAX_HIST  = 40;    // lecturas que guarda la gráfica
const MAX_ESP   = 12;    // máximo de espacios
const TIMEOUT   = 5000;  // ms de espera por lectura
const KEY       = 'smartpark_cfg_v1';
const PALETA    = ['#2dd4bf','#f5b82e','#a78bfa','#f472b6','#60a5fa','#fb923c','#34d399','#e879f9'];

const DEFAULTS = () => ({
  umbral: 30,
  intervalo: 3,
  demo: false,
  tema: 'dark',
  espacios: [
    { nombre:'Espacio 1', tipo:'distancia', id:'204', clave:'avg',       irOn:true,  irId:'260', irClave:'ir', umbral:null },
    { nombre:'Espacio 2', tipo:'binario',   id:'228', clave:'avengers1', irOn:false, irId:'',    irClave:'',   umbral:null }
  ]
});

/* =====================================================================
   UTILIDADES
   ===================================================================== */
const $ = (s, r) => (r || document).querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clone = o => JSON.parse(JSON.stringify(o));

function normEsp(e, i){
  e = e || {};
  const u = (e.umbral === null || e.umbral === undefined || e.umbral === '' || isNaN(Number(e.umbral))) ? null : Number(e.umbral);
  return {
    nombre: String(e.nombre || ('Espacio ' + (i + 1))),
    tipo:   e.tipo === 'binario' ? 'binario' : 'distancia',
    id:     (e.id === undefined || e.id === null) ? '' : String(e.id).trim(),
    clave:  String(e.clave || '').trim(),
    irOn:   !!e.irOn,
    irId:   (e.irId === undefined || e.irId === null) ? '' : String(e.irId).trim(),
    irClave:String(e.irClave || '').trim(),
    umbral: u
  };
}

function cargar(){
  const d = DEFAULTS();
  try{
    const raw = localStorage.getItem(KEY);
    if(raw){
      const o = JSON.parse(raw);
      if(typeof o.umbral === 'number' && o.umbral > 0) d.umbral = o.umbral;
      if(typeof o.intervalo === 'number' && o.intervalo >= 1) d.intervalo = o.intervalo;
      if(typeof o.demo === 'boolean') d.demo = o.demo;
      if(o.tema === 'light' || o.tema === 'dark') d.tema = o.tema;
      if(Array.isArray(o.espacios) && o.espacios.length) d.espacios = o.espacios.slice(0, MAX_ESP).map(normEsp);
    }
  }catch(e){}
  return d;
}
function guardar(){ try{ localStorage.setItem(KEY, JSON.stringify(cfg)); }catch(e){} }

let toastT = null;
function toast(msg, err){
  const t = $('#toast'); t.textContent = msg; t.className = 'on' + (err ? ' err' : '');
  clearTimeout(toastT); toastT = setTimeout(() => { t.className = ''; }, 2600);
}

/* =====================================================================
   ESTADO
   ===================================================================== */
let cfg   = cargar();
let datos = [];            // lecturas por espacio
let ultimoOk = null;       // marca de tiempo de la última lectura buena
let timer = null, ocupado = false;
let demoSt = [];
let sel = 'todos';         // espacio seleccionado en el historial
let draft = null, abiertos = new Set();

const umbralDe = e => (e.umbral !== null && e.umbral !== undefined) ? e.umbral : cfg.umbral;

function ajustarDatos(prev){
  datos = cfg.espacios.map((e, i) => {
    const p = prev && prev.espacios[i];
    const igual = p && p.tipo === e.tipo && p.id === e.id && p.clave === e.clave;
    return (igual && datos[i]) ? datos[i] : { estado:'nodata', v:null, ir:null, hist:[], cargado:false };
  });
}

/* =====================================================================
   LECTURA DEL SERVIDOR
   ===================================================================== */
async function leer(id, clave){
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), TIMEOUT);
  try{
    const url = BASE + '?id=' + encodeURIComponent(id) + '&c=' + encodeURIComponent(clave) + '&t=' + Date.now();
    const r = await fetch(url, { cache:'no-store', signal: ctrl.signal });
    if(!r.ok) return null;
    const v = parseFloat((await r.text()).trim());
    return isNaN(v) ? null : v;
  }catch(e){ return null; }
  finally{ clearTimeout(to); }
}

function calcEstado(e, v){
  if(v === null) return 'nodata';
  if(e.tipo === 'binario') return v >= 1 ? 'ocupado' : 'libre';
  if(v >= SIN_ECO) return 'libre';
  return v <= umbralDe(e) ? 'ocupado' : 'libre';
}

function aplicar(i, v, ir){
  const e = cfg.espacios[i], d = datos[i];
  d.cargado = true;
  d.v = v; d.ir = ir;
  d.estado = calcEstado(e, v);
  if(v !== null) ultimoOk = Date.now();
  if(e.tipo === 'distancia'){
    d.hist.push({ t: Date.now(), v: v });
    if(d.hist.length > MAX_HIST) d.hist.shift();
  }
}

async function leerTodo(){
  const res = await Promise.all(cfg.espacios.map(async e => {
    if(e.id === '' || e.clave === '') return { v:null, ir:null };
    const tieneIr = e.irOn && e.irId !== '' && e.irClave !== '';
    const [v, ir] = await Promise.all([ leer(e.id, e.clave), tieneIr ? leer(e.irId, e.irClave) : Promise.resolve(null) ]);
    return { v, ir };
  }));
  res.forEach((r, i) => aplicar(i, r.v, r.ir));
}

function demoTick(){
  cfg.espacios.forEach((e, i) => {
    const s = demoSt[i] || (demoSt[i] = { oc: i % 2 === 1, off: i % 5 === 4 });
    if(Math.random() < 0.12) s.oc = !s.oc;
    if(s.off){ aplicar(i, null, null); return; }
    const u = umbralDe(e);
    let v;
    if(e.tipo === 'binario') v = s.oc ? 1 : 0;
    else v = s.oc ? 8 + Math.random() * Math.max(4, u - 12) : u + 25 + Math.random() * 120;
    aplicar(i, v, e.irOn ? (s.oc ? 1 : 0) : null);
  });
}

async function ciclo(){
  if(ocupado) return;
  ocupado = true;
  try{
    if(cfg.demo) demoTick(); else await leerTodo();
    pintar(); dibujar();
  }finally{ ocupado = false; }
  clearTimeout(timer);
  timer = setTimeout(ciclo, cfg.intervalo * 1000);
}
function reiniciar(){ clearTimeout(timer); ciclo(); }

/* =====================================================================
   CONSTRUCCIÓN DE LA INTERFAZ (se rehace al cambiar la configuración)
   ===================================================================== */
function construir(){
  const cont = $('#spaces'), slots = $('#slots');
  cont.innerHTML = cfg.espacios.map((e, i) => `
    <article class="card s-nodata" data-i="${i}">
      <div class="sp-head">
        <div><h3>${esc(e.nombre)}</h3><small class="meta"></small></div>
        <span class="badge"></span>
      </div>
      <div class="sp-body">
        <div><span class="lbl lblv">Distancia actual</span><span class="val">—</span></div>
        <div class="irbox"><span class="lbl">Infrarrojo</span><div class="irrow"><span class="led"></span><em class="irtxt"></em></div></div>
      </div>
      <div class="meter"><div class="fill"></div><div class="mark"></div></div>
      <div class="scale"><span>0 cm</span><span class="uTxt"></span><span>${ESCALA} cm</span></div>
    </article>`).join('');
  slots.innerHTML = cfg.espacios.map((e, i) => `
    <div class="slot s-nodata" data-i="${i}"><span class="pl">${esc(abrev(e.nombre, i))}</span><div class="ic"></div></div>`).join('');

  // selector del historial
  const sh = $('#selHist');
  const opts = ['<option value="todos">Todos los espacios</option>'];
  cfg.espacios.forEach((e, i) => { if(e.tipo === 'distancia') opts.push(`<option value="${i}">${esc(e.nombre)}</option>`); });
  sh.innerHTML = opts.join('');
  if(!Array.from(sh.options).some(o => o.value === sel)) sel = 'todos';
  sh.value = sel;

  $('#subUmbral').textContent = 'Umbral de ocupado: ≤ ' + cfg.umbral + ' cm';
  document.documentElement.dataset.tema = cfg.tema;
  $('#btnTema').textContent = cfg.tema === 'dark' ? '☾' : '☀';
  pintar(); dibujar();
}

function abrev(n, i){
  const m = /(\d+)\s*$/.exec(n);
  return m ? 'P' + m[1] : 'P' + (i + 1);
}

/* =====================================================================
   PINTAR (actualiza valores sin reconstruir)
   ===================================================================== */
function pintar(){
  const cards = $('#spaces').children, slots = $('#slots').children;
  let libres = 0, ocup = 0, off = 0;

  cfg.espacios.forEach((e, i) => {
    const d = datos[i], c = cards[i], s = slots[i];
    if(!c || !s) return;
    const st = d.estado;
    if(st === 'libre') libres++; else if(st === 'ocupado') ocup++; else off++;

    c.className = 'card s-' + st;
    const sinCfg = (e.id === '' || e.clave === '');
    const badge = $('.badge', c);
    badge.textContent = st === 'libre' ? '✓ LIBRE' : st === 'ocupado' ? '● OCUPADO' : (d.cargado ? '⚠ SIN CONEXIÓN' : '… CONECTANDO');
    $('.meta', c).textContent = (e.tipo === 'distancia' ? 'Ultrasónico' + (e.irOn ? ' + Infrarrojo' : '') : 'Sensor binario') + (sinCfg ? ' · sin configurar' : ' · ID ' + e.id);

    // valor principal
    const val = $('.val', c), lbl = $('.lblv', c);
    const meter = $('.meter', c), scale = $('.scale', c);
    lbl.textContent = e.tipo === 'distancia' ? 'Distancia actual' : 'Lectura del sensor';
    if(d.v === null){
      val.textContent = d.cargado ? 'Sin conexión' : '—'; val.classList.add('peq');
      meter.classList.add('oculto'); scale.classList.add('oculto');
    }else if(e.tipo === 'binario'){
      val.textContent = d.v >= 1 ? 'Detectado (1)' : 'Sin detección (0)'; val.classList.add('peq');
      meter.classList.add('oculto'); scale.classList.add('oculto');
    }else{
      val.classList.remove('peq');
      val.textContent = d.v >= SIN_ECO ? 'Sin eco' : d.v.toFixed(1) + ' cm';
      meter.classList.remove('oculto'); scale.classList.remove('oculto');
      const u = umbralDe(e);
      $('.fill', c).style.width = Math.max(2, Math.min(100, d.v / ESCALA * 100)) + '%';
      $('.mark', c).style.left = Math.min(100, u / ESCALA * 100) + '%';
      $('.uTxt', c).textContent = 'Umbral: ' + u + ' cm';
    }
    if(e.tipo === 'binario'){ meter.classList.add('oculto'); scale.classList.add('oculto'); }

    // infrarrojo
    const led = $('.led', c), it = $('.irtxt', c);
    if(!e.irOn){ led.classList.remove('on'); it.textContent = 'No configurado'; }
    else if(d.ir === null){ led.classList.remove('on'); it.textContent = d.cargado ? 'Sin lectura' : '—'; }
    else if(d.ir >= 1){ led.classList.add('on'); it.textContent = 'Detecta vehículo'; }
    else { led.classList.remove('on'); it.textContent = 'Sin detección'; }

    // plano
    s.className = 'slot s-' + st;
    const ic = $('.ic', s);
    const marca = ic.dataset.st;
    if(marca !== st){
      ic.dataset.st = st;
      ic.style.display = 'flex'; ic.style.flexDirection = 'column'; ic.style.alignItems = 'center';
      ic.innerHTML = st === 'ocupado' ? '<svg class="carsvg"><use href="#car"/></svg>'
                   : st === 'libre'   ? '<div class="big">✓</div><div class="msg">Disponible</div>'
                   : '<div class="big">?</div><div class="msg">Sin conexión</div>';
    }
  });

  const total = cfg.espacios.length, con = libres + ocup;
  $('#kTotal').textContent = total;
  $('#kLibres').textContent = libres;
  $('#kOcup').textContent = ocup;
  $('#kOff').textContent = off;
  const pct = con ? Math.round(ocup / con * 100) : null;
  $('#kPct').textContent = pct === null ? '--' : pct + ' %';
  $('#kBar').style.width = (pct || 0) + '%';

  // pastilla de conexión
  const pill = $('#pill'), pt = $('#pillTxt');
  if(cfg.demo){ pill.className = 'pill demo'; pt.textContent = 'Modo demo'; }
  else if(!datos.some(d => d.cargado)){ pill.className = 'pill'; pt.textContent = 'Conectando…'; }
  else if(con === total && total > 0){ pill.className = 'pill ok'; pt.textContent = 'Conectado'; }
  else if(con > 0){ pill.className = 'pill parcial'; pt.textContent = 'Parcial · ' + con + '/' + total; }
  else { pill.className = 'pill off'; pt.textContent = 'Sin conexión'; }
  hace();
}

function hace(){
  const u = $('#ultAct');
  if(ultimoOk === null){ u.textContent = 'sin datos'; return; }
  const s = Math.max(0, Math.round((Date.now() - ultimoOk) / 1000));
  u.textContent = 'Última actualización hace ' + (s < 60 ? s + ' s' : Math.floor(s / 60) + ' min');
}
setInterval(hace, 1000);

/* =====================================================================
   GRÁFICA (canvas, sin librerías)
   ===================================================================== */
function fmtHora(t){
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function dibujar(){
  const cv = $('#chart'); if(!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight; if(!w || !h) return;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  const cs = getComputedStyle(document.documentElement);
  const col = n => cs.getPropertyValue(n).trim();
  const cMuted = col('--muted'), cBorde = col('--borde'), cIr = col('--ir');

  const series = [];
  cfg.espacios.forEach((e, i) => {
    if(e.tipo !== 'distancia') return;
    if(sel !== 'todos' && String(i) !== sel) return;
    series.push({ i, e, c: PALETA[i % PALETA.length], h: datos[i].hist });
  });

  // leyenda
  const umbralGraf = (sel !== 'todos' && series[0]) ? umbralDe(series[0].e) : cfg.umbral;
  $('#leg').innerHTML = series.map(s => `<span><i style="background:${s.c}"></i>${esc(s.e.nombre)}</span>`).join('')
    + `<span><i class="dash"></i>Umbral (${umbralGraf} cm)</span>`;

  const L = 46, R = 14, T = 22, B = 30, pw = w - L - R, ph = h - T - B;
  const hayDatos = series.some(s => s.h.some(p => p.v !== null));

  let maxV = Math.max(100, umbralGraf + 20);
  series.forEach(s => s.h.forEach(p => { if(p.v !== null && p.v > maxV) maxV = p.v; }));
  maxV = Math.min(400, Math.ceil(maxV / 50) * 50);
  const paso = maxV <= 200 ? 50 : 100;
  const Y = v => T + ph - (v / maxV) * ph;

  ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
  ctx.strokeStyle = cBorde; ctx.fillStyle = cMuted; ctx.lineWidth = 1;
  for(let v = 0; v <= maxV; v += paso){
    const y = Math.round(Y(v)) + .5;
    ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillText(String(v), L - 8, y);
  }
  ctx.textAlign = 'left'; ctx.fillText('cm', 8, 8);

  if(!hayDatos){
    ctx.textAlign = 'center'; ctx.fillStyle = cMuted; ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(datos.some(d => d.cargado) ? 'Sin datos para graficar (sin conexión)' : 'Esperando datos…', L + pw / 2, T + ph / 2);
    return;
  }

  const paso_x = pw / (MAX_HIST - 1);
  const X = (j, len) => L + pw - (len - 1 - j) * paso_x;

  // umbral
  ctx.save(); ctx.setLineDash([6, 4]); ctx.strokeStyle = cIr; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(L, Y(umbralGraf)); ctx.lineTo(L + pw, Y(umbralGraf)); ctx.stroke(); ctx.restore();

  // etiquetas de tiempo
  const ref = series.reduce((a, s) => (!a || s.h.length > a.length) ? s.h : a, null) || [];
  if(ref.length){
    const k = Math.max(1, Math.ceil(78 / paso_x));
    ctx.fillStyle = cMuted; ctx.textBaseline = 'top'; ctx.textAlign = 'center'; ctx.font = '10.5px system-ui, sans-serif';
    for(let j = ref.length - 1; j >= 0; j -= k){
      const x = Math.min(Math.max(X(j, ref.length), L + 24), w - 26);
      ctx.fillText(fmtHora(ref[j].t), x, T + ph + 8);
    }
  }

  // series
  series.forEach(s => {
    const len = s.h.length;
    ctx.strokeStyle = s.c; ctx.fillStyle = s.c; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    let abierto = false;
    ctx.beginPath();
    s.h.forEach((p, j) => {
      if(p.v === null){ abierto = false; return; }
      const x = X(j, len), y = Y(Math.min(p.v, maxV));
      if(!abierto){ ctx.moveTo(x, y); abierto = true; } else ctx.lineTo(x, y);
    });
    ctx.stroke();
    s.h.forEach((p, j) => {
      if(p.v === null) return;
      ctx.beginPath(); ctx.arc(X(j, len), Y(Math.min(p.v, maxV)), 2.6, 0, 6.2832); ctx.fill();
    });
  });
}
if(window.ResizeObserver) new ResizeObserver(() => dibujar()).observe($('.chartbox'));
else window.addEventListener('resize', dibujar);

$('#selHist').addEventListener('change', ev => { sel = ev.target.value; dibujar(); });
$('#limpiar').addEventListener('click', () => { datos.forEach(d => { d.hist = []; }); dibujar(); });

/* =====================================================================
   PANEL DE CONFIGURACIÓN
   ===================================================================== */
const drawer = $('#drawer'), overlay = $('#overlay');

function abrirCfg(){
  draft = clone(cfg); abiertos = new Set([0]);
  renderForm();
  drawer.classList.add('on'); overlay.classList.add('on'); drawer.setAttribute('aria-hidden', 'false');
}
function cerrarCfg(){
  drawer.classList.remove('on'); overlay.classList.remove('on'); drawer.setAttribute('aria-hidden', 'true');
}

function renderForm(){
  $('#umbR').value = Math.min(200, draft.umbral); $('#umbN').value = draft.umbral;
  $('#intN').value = draft.intervalo;
  $('#cantN').textContent = draft.espacios.length;
  $('#demo').checked = draft.demo;
  $('#menos').disabled = draft.espacios.length <= 1;
  $('#mas').disabled = draft.espacios.length >= MAX_ESP;
  $('#addEsp').style.display = draft.espacios.length >= MAX_ESP ? 'none' : '';
  $('#lista').innerHTML = draft.espacios.map((e, i) => `
    <details class="acc" data-i="${i}" data-ir="${e.irOn ? 1 : 0}" data-tipo="${e.tipo}" ${abiertos.has(i) ? 'open' : ''}>
      <summary><span>${esc(e.nombre) || 'Espacio'}</span><button class="del" data-del="${i}" title="Eliminar espacio" aria-label="Eliminar espacio">🗑</button></summary>
      <div class="acc-b">
        <div><label>Nombre</label><input type="text" data-f="nombre" value="${esc(e.nombre)}"></div>
        <div><label>Tipo de sensor</label>
          <select class="f" data-f="tipo">
            <option value="distancia" ${e.tipo === 'distancia' ? 'selected' : ''}>Distancia (cm)</option>
            <option value="binario" ${e.tipo === 'binario' ? 'selected' : ''}>Binario 1/0 (Hall)</option>
          </select></div>
        <div><label>ID del dispositivo</label><input type="text" inputmode="numeric" data-f="id" value="${esc(e.id)}"></div>
        <div><label>Clave</label><input type="text" data-f="clave" value="${esc(e.clave)}"></div>
        <div class="full onlyd"><label class="chk"><input type="checkbox" data-f="irOn" ${e.irOn ? 'checked' : ''}> Sensor infrarrojo asociado</label></div>
        <div class="irf onlyd"><label>ID infrarrojo</label><input type="text" inputmode="numeric" data-f="irId" value="${esc(e.irId)}"></div>
        <div class="irf onlyd"><label>Clave infrarrojo</label><input type="text" data-f="irClave" value="${esc(e.irClave)}"></div>
        <div class="full onlyd"><label>Umbral propio (cm, opcional · vacío = usa el general)</label><input type="number" min="1" max="400" data-f="umbral" value="${e.umbral === null ? '' : e.umbral}"></div>
      </div>
    </details>`).join('');
}

function nuevoEspacio(){
  return { nombre:'Espacio ' + (draft.espacios.length + 1), tipo:'distancia', id:'', clave:'', irOn:false, irId:'', irClave:'', umbral:null };
}

$('#btnCfg').addEventListener('click', abrirCfg);
$('#cerrar').addEventListener('click', cerrarCfg);
overlay.addEventListener('click', cerrarCfg);
document.addEventListener('keydown', ev => { if(ev.key === 'Escape') cerrarCfg(); });

$('#umbR').addEventListener('input', ev => { draft.umbral = Number(ev.target.value); $('#umbN').value = ev.target.value; });
$('#umbN').addEventListener('input', ev => { const v = Number(ev.target.value); draft.umbral = v; if(v >= 5 && v <= 200) $('#umbR').value = v; });
$('#intN').addEventListener('input', ev => { draft.intervalo = Number(ev.target.value); });
$('#demo').addEventListener('change', ev => { draft.demo = ev.target.checked; });

$('#mas').addEventListener('click', () => {
  if(draft.espacios.length >= MAX_ESP) return;
  draft.espacios.push(nuevoEspacio()); abiertos.add(draft.espacios.length - 1); renderForm();
});
$('#addEsp').addEventListener('click', () => $('#mas').click());
$('#menos').addEventListener('click', () => {
  if(draft.espacios.length <= 1) return;
  draft.espacios.pop(); abiertos.delete(draft.espacios.length); renderForm();
});

const lista = $('#lista');
lista.addEventListener('click', ev => {
  const b = ev.target.closest('[data-del]');
  if(!b) return;
  ev.preventDefault(); ev.stopPropagation();
  if(draft.espacios.length <= 1){ toast('Debe quedar al menos un espacio', true); return; }
  draft.espacios.splice(Number(b.dataset.del), 1); abiertos = new Set(); renderForm();
});
lista.addEventListener('toggle', ev => {
  const d = ev.target; if(!d.matches || !d.matches('details.acc')) return;
  const i = Number(d.dataset.i); if(d.open) abiertos.add(i); else abiertos.delete(i);
}, true);
function editar(ev){
  const t = ev.target, f = t.dataset && t.dataset.f; if(!f) return;
  const det = t.closest('details'); const i = Number(det.dataset.i);
  const e = draft.espacios[i]; if(!e) return;
  e[f] = (t.type === 'checkbox') ? t.checked : t.value;
  if(f === 'nombre') $('summary span', det).textContent = t.value || 'Espacio';
  if(f === 'irOn') det.dataset.ir = t.checked ? 1 : 0;
  if(f === 'tipo') det.dataset.tipo = t.value;
}
lista.addEventListener('input', editar);
lista.addEventListener('change', editar);

$('#reset').addEventListener('click', () => {
  const d = DEFAULTS(); d.tema = draft.tema; draft = d; abiertos = new Set([0]); renderForm();
  toast('Valores por defecto cargados. Pulsa Guardar para aplicarlos.');
});

$('#guardar').addEventListener('click', () => {
  const u = Number(draft.umbral), it = Number(draft.intervalo);
  if(!(u >= 1 && u <= 400)){ toast('Umbral inválido (1 a 400 cm)', true); return; }
  if(!(it >= 1 && it <= 60)){ toast('Intervalo inválido (1 a 60 s)', true); return; }
  const prev = cfg;
  cfg = {
    umbral: u, intervalo: it, demo: !!draft.demo, tema: draft.tema,
    espacios: draft.espacios.slice(0, MAX_ESP).map(normEsp)
  };
  demoSt = [];
  guardar(); ajustarDatos(prev); construir(); reiniciar(); cerrarCfg();
  toast('Configuración guardada');
});

$('#btnTema').addEventListener('click', () => {
  cfg.tema = cfg.tema === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.tema = cfg.tema;
  $('#btnTema').textContent = cfg.tema === 'dark' ? '☾' : '☀';
  guardar(); dibujar();
});

/* =====================================================================
   INICIO
   ===================================================================== */
ajustarDatos(null);
construir();
ciclo();
})();
