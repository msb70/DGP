/* plancierre.js v1.0 · 10-dic-2026 (Miguel) · Planificación continua, fase 2 (F5): hora de corte y cierre del plan.
   - Cada día planificado tiene un estado en la tabla planificacion_dia: «borrador» desde la primera propuesta, «cerrado» cuando
     alguien lo cierra o cuando se libera el primer viaje (trigger en la base; en demo, liberar() lo hace aquí).
   - Con el plan cerrado, «Generar propuesta» queda bloqueado (app.js) y los cambios se hacen con «Encajar nuevos» o
     «Asignar camión…», siempre con causa. Reabrir pide causa. Todo queda en la auditoría.
   - Regla hora_corte (HH:MM, hora de Panamá, del día ANTERIOR): los paquetes importados después son «tardíos» y encajarlos pide
     causa. Vacía = sin corte (pendiente de que DGP la decida). */
const pdHoraCorte = () => { const h = String((R('hora_corte') || {}).hora || '').trim(); return /^\d{1,2}:\d{2}$/.test(h) ? h.padStart(5, '0') : null; };
/* Momento del corte para el día F: el día anterior a la hora de corte, en hora de Panamá (UTC-5, sin horario de verano). */
const pdCorteDe = F => { const h = pdHoraCorte(); return h ? new Date(`${sumarDias(F, -1)}T${h}:00-05:00`).toISOString() : null; };
const pdTardio = (p, F) => { const c = pdCorteDe(F); return !!(c && p && p.created_at && new Date(p.created_at) > new Date(c)); };
const pdFila = F => (S.planDia || {})[F] || null;
const pdCerrado = F => (pdFila(F) || {}).estado === 'cerrado';

async function pdGuardar(F, patch) {
  const row = Object.assign({ fecha: F, updated_at: new Date().toISOString() }, patch);
  await DB.upsert('planificacion_dia', [row], 'fecha');
  S.planDia = S.planDia || {}; S.planDia[F] = Object.assign({}, S.planDia[F] || { creada_en: row.updated_at }, row);
}
/* Primera propuesta del día: el plan nace en borrador (si ya existe, no se toca: conserva quién y cuándo lo creó). */
async function planDiaRegistrar(F) {
  if (pdFila(F)) return;
  try { await pdGuardar(F, { estado: 'borrador', creada_en: new Date().toISOString(), creada_por: ACTOR }); }
  catch (e) { console.warn('plan del día', e); }   // sin la tabla (migración pendiente) la propuesta sigue funcionando
}
async function planDiaCerrar(F, por, motivo, silencioso) {
  if (pdCerrado(F)) return;
  try {
    await pdGuardar(F, { estado: 'cerrado', cerrada_en: new Date().toISOString(), cerrada_por: por || ACTOR, motivo: motivo || null });
    await DB.audit('planificacion', 'plan_cerrado', `${fmtFecha(F)}: plan cerrado por ${por || ACTOR}${motivo ? ' · ' + motivo : ''}`, por || ACTOR, por === 'automático');
    if (!silencioso) { toast(`Plan del ${fmtFecha(F)} cerrado`); render(); }
  } catch (e) { if (!silencioso) toast('No se pudo cerrar el plan: ' + (e.message || e)); }
}
function pdCerrarDialogo(F) {
  if (!exige('planificar')) return;
  modal(`<h2>Cerrar el plan del ${esc(fechaLarga(F))}</h2>
    <p class="mini">Con el plan cerrado ya no se puede «Generar propuesta» para ese día: los paquetes que lleguen se meten con «Encajar nuevos» o «Asignar camión…», siempre con una causa. Se puede reabrir. El plan también se cierra solo al liberar el primer viaje del día.</p>
    <label class="f">Nota (opcional)<input id="pd-nota" maxlength="200" placeholder="Ej.: plan revisado con bodega"></label>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="pd-go">Cerrar plan</button></div>`);
  $('pd-go').onclick = async () => { const n = $('pd-nota').value.trim(); $('pd-go').disabled = true; closeModal(); await planDiaCerrar(F, ACTOR, n || null); };
}
function pdReabrirDialogo(F) {
  if (!exige('planificar')) return;
  const f = pdFila(F) || {};
  modal(`<h2>Reabrir el plan del ${esc(fechaLarga(F))}</h2>
    <p class="mini">Se cerró${f.cerrada_en ? ' el ' + esc(fmtFechaHora(f.cerrada_en)) : ''}${f.cerrada_por ? ' (' + esc(f.cerrada_por) + ')' : ''}${f.motivo ? ': ' + esc(f.motivo) : ''}. Reabierto, «Generar propuesta» vuelve a repartir lo que no esté fijado. Los viajes ya liberados no se tocan nunca.</p>
    <label class="f">Causa *<input id="pd-causa" maxlength="200" placeholder="Ej.: llegó un pedido grande que cambia la ruta"></label>
    <div class="form-err" id="pd-err" hidden></div>
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn sec" data-accion="cerrar">Cancelar</button><button class="btn" id="pd-go">Reabrir</button></div>`);
  $('pd-go').onclick = async () => {
    const c = $('pd-causa').value.trim(); if (c.length < 3) return formError('pd-err', 'Escribe la causa.', 'pd-causa');
    $('pd-go').disabled = true; closeModal();
    try {
      await pdGuardar(F, { estado: 'borrador', cerrada_en: null, cerrada_por: null, motivo: `reabierto por ${ACTOR}: ${c}` });
      await DB.audit('planificacion', 'plan_reabierto', `${fmtFecha(F)}: plan reabierto · causa: ${c}`, ACTOR, false);
      toast(`Plan del ${fmtFecha(F)} reabierto`); render();
    } catch (e) { toast('No se pudo reabrir el plan: ' + (e.message || e)); }
  };
}

function pdRender() {
  const F = planFecha(), f = pdFila(F), cerrado = pdCerrado(F), b = $('b-cerrar-plan'), box = $('plan-estado');
  const hayPlan = S.rutas.some(r => r.fecha === F && !CERRADAS.includes(r.estado));
  if (b) {
    b.hidden = !(puede('planificar') && F >= hoy() && (hayPlan || cerrado));
    b.textContent = cerrado ? 'Reabrir plan' : 'Cerrar plan';
    b.onclick = () => cerrado ? pdReabrirDialogo(F) : pdCerrarDialogo(F);
  }
  const bp = $('b-plan'); if (bp && cerrado) { bp.disabled = true; bp.title = 'El plan de este día está cerrado: reábrelo para regenerar'; } else if (bp) bp.title = '';
  if (!box) return;
  const corte = pdCorteDe(F);
  const txtCorte = corte ? `corte ${esc(pdHoraCorte())} del ${esc(fmtFecha(sumarDias(F, -1)))}` : 'sin hora de corte (regla «hora_corte»)';
  box.innerHTML = !hayPlan && !f ? '' : `<div class="mini" style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
    ${cerrado ? `<span class="pill p-crit nodot">Plan cerrado</span> ${f.cerrada_en ? esc(fmtFechaHora(f.cerrada_en)) : ''}${f.cerrada_por ? ' · ' + esc(f.cerrada_por) : ''}${f.motivo ? ' · ' + esc(f.motivo) : ''} · los cambios van con causa`
      : `<span class="pill p-info nodot">Plan en borrador</span>${f && f.creada_en ? ` creado ${esc(fmtFechaHora(f.creada_en))}${f.creada_por ? ' por ' + esc(f.creada_por) : ''}` : ''}`}
    · ${txtCorte}</div>`;
}
