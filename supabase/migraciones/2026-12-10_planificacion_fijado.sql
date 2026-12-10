-- 10-dic-2026 (Miguel) · Planificación continua, fase 1 (F1): fijar viajes y paquetes.
-- Hasta ahora un viaje creado a mano se reconocía por el texto de la causa de su pedido de origen («Viaje nuevo <código> con
-- <placa>»), y un paquete pasado a mano a un camión del motor se volvía a repartir al rehacer la propuesta. Con estas columnas
-- el motor respeta en la base cualquier decisión del usuario:
--   rutas.origen  'motor' | 'manual' (quién creó el viaje)
--   rutas.fijado  el motor no toca el viaje ni su camión al rehacer la propuesta
--   pedidos.fijado (+ quién y cuándo) el paquete se queda en su viaje al rehacer la propuesta
-- Solo añade columnas con valor por defecto: el código anterior sigue funcionando. Idempotente.
alter table public.rutas   add column if not exists origen     text not null default 'motor';
alter table public.rutas   add column if not exists fijado     boolean not null default false;
alter table public.pedidos add column if not exists fijado     boolean not null default false;
alter table public.pedidos add column if not exists fijado_por text;
alter table public.pedidos add column if not exists fijado_en  timestamptz;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'rutas_origen_chk') then
    alter table public.rutas add constraint rutas_origen_chk check (origen in ('motor', 'manual'));
  end if;
end $$;

-- Backfill: viajes manuales que hoy se reconocen por la causa de su pedido de origen (crearViajeManual)
update public.rutas r set origen = 'manual', fijado = true
 where r.origen = 'motor'
   and exists (select 1 from public.pedidos p
                where p.ruta_id = r.id
                  and p.causa like 'Viaje nuevo ' || r.codigo || ' con %');

-- Backfill: paquetes pasados a mano a un camión que todavía no ha salido (moverPedido / anexarRuta / anexo consentido)
update public.pedidos p set fijado = true, fijado_por = 'migración 10-dic', fijado_en = now()
 where p.fijado = false and p.ruta_id is not null
   and (p.causa like 'Anexado a %' or p.causa like 'Anexado desde %')
   and exists (select 1 from public.rutas r where r.id = p.ruta_id
                and r.estado not in ('liberada', 'en_ruta', 'cerrada', 'conciliada', 'cancelada'));
