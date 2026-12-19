# Informe y propuesta: productos compuestos (bolsones, bolsitas y similares)

**Fecha:** 26/11/2026  
**Estado:** fase 1 implementada en la copia local `corralon_prod_test` (26/11/2026): migración, modelos, API de producción, receta en el modal de producto, filtros de venta/compra y soporte offline. Pendiente validación en producción, definición de recetas reales y control de stock de bolsas.  
**Alcance:** backend (Node/Express/Sequelize/TiDB), frontend (React/Vite) y modo offline (Dexie).

---

## 1. Resumen ejecutivo

Hoy el sistema trata cada presentación (por ejemplo "Arena Mediana BOLSON") como un **producto simple con stock propio**. Al venderla, descuenta únicamente ese producto; no descuenta la arena ni la bolsa que se consumieron para armarlo. El resultado es un stock que no representa la realidad: en la copia local de producción los bolsones y bolsitas tienen stock negativo, mientras que la arena a granel casi no se mueve.

La solución propuesta es modelar estos artículos como **productos compuestos con receta (BOM)**:

- **Insumos:** arena, piedra, tierra, bolsas, etc.
- **Compuestos:** bolsón de arena, bolsita de arena, bolsón de piedra, etc.
- **Receta:** qué insumos y en qué cantidad consume cada unidad del compuesto.

Se recomienda implementar en dos etapas:

1. **Compuesto almacenado con producción simple (fase 1, recomendada):** el compuesto tiene stock propio; se registra la producción (aunque la orden sea verbal) para consumir insumos y generar el terminado. La venta descuenta el terminado.
2. **Compuesto derivado (fase 2, opcional):** para productos que se armen en el momento de la venta; no tienen stock propio y la venta descuenta los insumos.

El relevamiento confirma que los bolsones y bolsitas **se prearman** y que la **orden de producción es verbal**. Por eso el modo principal debe ser **almacenado**, con una acción simple de "Producir" desde el modal del producto que no exige una orden formal. Hoy no se controla el stock de bolsas; se recomienda incorporarlo, pero puede quedar solo como costo si el negocio prefiere no controlarlo.

**No se recomienda usar los "combos" actuales para esto.** Los combos son promociones automáticas: se aplican cuando el carrito ya contiene sus componentes, no son un producto con stock propio, no validan stock de componentes y no resuelven notas de crédito ni costos. Sirven para otra cosa.

### 1.1 Decisiones relevadas (26/11/2026)

- Los bolsones y bolsitas **se prearman**; la orden de producción es **verbal**.
- La orden verbal no exige un módulo de planificación: alcanza con **registrar la producción** (producto, cantidad, fecha y usuario) para mover el stock.
- La producción se registra desde el **modal del producto**, con un campo numérico y un botón "Producir"; sin impresiones por ahora.
- En Ventas no se auto-produce: si falta el terminado, se mantiene el aviso de stock insuficiente, enriquecido con la sugerencia de producirlo o el detalle de insumos faltantes.
- Hoy **no se controla el stock de bolsas**. El cliente está abierto a hacerlo; se recomienda controlarlas para saber cuántos bolsones se pueden armar.
- Se implementó la **fase 1** en la copia local: receta, producción desde el modal, stock terminado, validaciones de venta/compra y offline. La publicación a producción queda pendiente de aprobación y de cargar las recetas reales.

---

## 2. Situación actual

### 2.1 Evidencia en la copia local

Datos de `corralon_prod_test` (copia de producción del 25/11/2026):

| Producto | ID | Stock | Costo | Precio | Unidad |
|---|---:|---:|---:|---:|---|
| Arena Mediana | 106 | 2,450 | 18.000,00 | 30.000,00 | m3 |
| Arena Mediana BOLSON | 150109 | **-28,000** | 11.700,00 | 35.000,00 | Unidad |
| Arena Mediana en BOLSITA | 150108 | **-345,000** | 450,00 | 900,00 | Unidad |
| Piedra Triturada 6-19 BOLSON | 150113 | **-14,000** | 18.000,00 | 50.000,00 | Unidad |
| Piedra Triturada 6-19 BOLSITA | 150112 | **-149,000** | 500,00 | 1.300,00 | Unidad |
| Tierra colorada BOLSON | 300106 | **999.999,000** | 12.000,00 | 30.000,00 | Unidad |
| Piedra Triturada 6-19 | 107 | 0,000 | 20.000,00 | 40.000,00 | Kilogramo |
| Tierra colorada | 120106 | 18,000 | 65.000,00 | 95.000,00 | m3 |

Observaciones:

- Los terminados tienen stock negativo o un valor de relleno (999.999). No son stocks reales.
- La arena a granel tiene solo 2,450 m3, aunque se vendieron muchos bolsones y bolsitas.
- No existe en la copia local un insumo "Bolsa" o "Bolsa bolsón". Si el corralón las compra, hoy no se controlan.
- El costo del bolsón (11.700) no es trazable contra el costo de la arena (18.000/m3) ni contra una bolsa. Sin la receta no se puede saber si el margen informado es real.
- La unidad de "Piedra Triturada 6-19" está cargada como Kilogramo, pero los precios y las presentaciones parecen expresados por m3/Tn. Hay que unificar unidades antes de definir recetas.

### 2.2 Cómo funciona hoy el sistema

#### Producto simple

- `stocks.stock` es la única fuente de verdad (`back/Models/StocksModel.js`).
- Al vender, `createSale` valida el stock del producto y lo descuenta (`back/controllers/Controller.js:2721` y `:2818`).
- Al comprar, `createFullPurchase` incrementa el stock y actualiza el costo (`back/controllers/Controller.js:986-1007`).
- Al emitir una nota de crédito, se repone el stock del `saleDetail.stock_id` (`back/controllers/creditNoteController.js:175-200`).
- El stock se puede editar manualmente desde Stock (`PUT /upstock/:id`, `back/controllers/Controller.js:1663`).
- No existe un historial de movimientos de stock; solo quedan ventas, compras y auditoría.

#### Combos actuales

- `ComboModel` y `ComboItemModel` representan promociones: nombre, código, precio, vigencia y componentes.
- En el frontend se aplican **automáticamente** cuando el carrito contiene los componentes (`front/src/components/Ventas.jsx:923`).
- Al vender un combo, el backend crea un detalle con `combo_id` y descuenta los componentes (`back/controllers/Controller.js:2748-2762`).
- Limitaciones detectadas:
  - No valida stock de los componentes antes de descontar; puede dejar stock negativo.
  - Ignora `component_presentation_id` al descontar: si el componente es una presentación (por ejemplo, pack de 100 bolsas), descuenta 1 en lugar de 100 (`back/controllers/Controller.js:2757-2760`).
  - Tampoco convierte presentaciones en el cálculo de costo del informe de rentabilidad (`back/controllers/Controller.js:6607`).
  - La nota de crédito no repone componentes de un combo: el detalle del combo no tiene `stock_id` (`back/controllers/creditNoteController.js:196`).
  - No tiene stock propio ni costo propio; el costo se calcula con una subconsulta y no queda congelado en la venta.
  - El modo offline no actualiza el stock local de los componentes (`front/src/services/syncService.js:616-627`).
- En la copia local **no hay combos configurados**. No son la herramienta adecuada para este caso.

#### Presentaciones

- `ProductPresentationsModel` permite vender un producto base en presentaciones (docena, pack de 6, etc.) multiplicando `quantity_in_base_units`.
- Sirve para un solo producto base; no puede consumir dos insumos distintos (arena + bolsa). Por eso no alcanza para los bolsones.

#### Ventas, presupuestos y notas de crédito

- La venta guarda un detalle por producto; si es compuesto, hoy se guardaría como un producto simple más.
- Los presupuestos guardan el producto y el precio; al convertirlos en venta se usa `createSale`, por lo que heredarían el nuevo comportamiento sin cambios adicionales.
- La nota de crédito trabaja sobre `sale_detail_id` y repone stock solo si el detalle tiene `stock_id`. Para compuestos hay que reponer los insumos o el terminado según el modo.

### 2.3 Problemas concretos

1. **Stock de insumos no vinculado:** vender un bolsón no descuenta arena ni bolsa.
2. **Stock de terminados irreal:** los terminados se venden sin producirse, por eso quedan negativos.
3. **Costo y margen poco confiables:** el costo del terminado no se calcula desde sus componentes.
4. **Compras desconectadas:** comprar arena o bolsas no impacta en la disponibilidad de los bolsones.
5. **Devoluciones incompletas:** una nota de crédito de un compuesto no repone los insumos correctamente.
6. **Offline incompleto:** no se descuentan componentes en IndexedDB ni se valida su stock.
7. **Sin trazabilidad:** no se registra qué insumos consumió cada venta ni cada producción.
8. **Concurrencia:** la validación de stock no bloquea las filas antes de descontar; dos ventas simultáneas pueden sobrevender.

---

## 3. Opciones evaluadas

| Opción | Cómo funciona | Ventajas | Desventajas | Veredicto |
|---|---|---|---|---|
| Producto simple con stock propio (actual) | Se carga el bolsón como producto y se ajusta su stock a mano | Cero desarrollo | No descuenta insumos, stock irreal, costo y margen malos | No sirve |
| Combo actual | Promoción automática que descuenta componentes al vender | Ya existe | No es un producto con stock, no valida, no devuelve, no costea, offline incompleto | No usar para esto |
| Presentación de producto | El bolsón es una presentación de la arena | Simple | Solo consume un producto; no incluye la bolsa | Insuficiente |
| **Compuesto derivado (BOM)** | El compuesto no tiene stock; la venta descuenta los insumos | Stock de insumos correcto, simple, sin producción | No hay stock físico de terminados; la disponibilidad es calculada | **Fase 2 opcional** |
| **Compuesto almacenado + producción simple** | Se producen bolsones: se consumen insumos y se genera stock terminado | Refleja el stock físico y la operación real de prearmado | Requiere registrar la producción y hacer conteo inicial | **Fase 1 recomendada** |

---

## 4. Solución propuesta

### 4.1 Conceptos

- **Insumo:** producto simple que se compra y se consume (arena, piedra, tierra, bolsa).
- **Compuesto:** producto que se vende y está formado por insumos según una receta.
- **Receta / BOM:** lista de componentes con cantidad por unidad de compuesto.
- **Compuesto derivado:** no tiene stock propio; su disponibilidad se calcula desde los insumos y la venta los descuenta.
- **Compuesto almacenado:** tiene stock propio; se produce consumiendo insumos y luego se vende.
- **Consumo:** registro de los insumos que consumió una venta o una producción.
- **Producción verbal:** la orden física no se planifica en el sistema; se registra el hecho (producto, cantidad, fecha y usuario) para mover el stock.

### 4.2 Modelo de datos propuesto

#### Cambios en `stocks`

```sql
ALTER TABLE stocks
  ADD COLUMN product_type ENUM('simple','composite') NOT NULL DEFAULT 'simple',
  ADD COLUMN stock_mode ENUM('stocked','derived') NOT NULL DEFAULT 'stocked',
  ADD COLUMN is_sellable TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN is_purchasable TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN extra_cost DECIMAL(12,2) NOT NULL DEFAULT 0;
```

- `product_type`: simple o compuesto.
- `stock_mode`: `stocked` (stock propio, caso principal) o `derived` (disponibilidad calculada). Para simples siempre `stocked`.
- `is_sellable`: permite ocultar insumos que no se venden (por ejemplo, bolsas).
- `is_purchasable`: permite ocultar compuestos de la pantalla de compras, salvo que se compren prearmados.
- `extra_cost`: costo adicional opcional (mano de obra, overhead, packaging no inventariable).

#### Receta

```sql
CREATE TABLE product_components (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  parent_stock_id INT NOT NULL,
  component_stock_id INT NOT NULL,
  quantity DECIMAL(12,4) NOT NULL,
  waste_percent DECIMAL(5,2) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_parent_component (parent_stock_id, component_stock_id),
  KEY idx_component (component_stock_id),
  CONSTRAINT fk_pc_parent FOREIGN KEY (parent_stock_id) REFERENCES stocks(id) ON DELETE CASCADE,
  CONSTRAINT fk_pc_component FOREIGN KEY (component_stock_id) REFERENCES stocks(id) ON DELETE RESTRICT
);
```

- `quantity` se expresa siempre en la **unidad base del componente** (m3, unidad, kg).
- `waste_percent` permite agregar merma (por ejemplo, 3% de arena).
- No se guarda `presentation_id` en la receta para evitar ambigüedad: si el usuario elige una presentación en la UI, se convierte a unidad base antes de guardar.

#### Consumo por venta de compuesto derivado (snapshot)

```sql
CREATE TABLE sale_detail_components (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  sale_detail_id BIGINT NOT NULL,
  component_stock_id INT NOT NULL,
  quantity DECIMAL(12,4) NOT NULL,
  unit_cost DECIMAL(12,4) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sdc_detail (sale_detail_id),
  CONSTRAINT fk_sdc_detail FOREIGN KEY (sale_detail_id) REFERENCES sales_details(id) ON DELETE CASCADE,
  CONSTRAINT fk_sdc_component FOREIGN KEY (component_stock_id) REFERENCES stocks(id) ON DELETE RESTRICT
);
```

Esta tabla se usa para compuestos derivados. Para compuestos almacenados, el consumo se registra en `production_order_components`.

Es clave para:

- Reponer los insumos correctos en una devolución.
- Congelar el costo real de la venta.
- Auditar qué se consumió.
- No depender de la receta actual si cambia en el futuro.

#### Producción (fase 1, registro simple)

```sql
CREATE TABLE production_orders (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  composite_stock_id INT NOT NULL,
  quantity DECIMAL(12,4) NOT NULL,
  total_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
  status ENUM('confirmada','anulada') NOT NULL DEFAULT 'confirmada',
  user_id INT NULL,
  notes VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE production_order_components (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  production_order_id BIGINT NOT NULL,
  component_stock_id INT NOT NULL,
  quantity DECIMAL(12,4) NOT NULL,
  unit_cost DECIMAL(12,4) NOT NULL
);
```

La orden verbal se registra como un movimiento simple: desde el modal del producto, el usuario ingresa la cantidad y presiona "Producir"; el sistema consume los insumos y aumenta el terminado. No se requiere planificación ni una orden formal, y no hay impresión por ahora.

#### Historial de movimientos (recomendado, opcional en fase 1)

```sql
CREATE TABLE stock_movements (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  stock_id INT NOT NULL,
  movement_type ENUM('sale','purchase','production_in','production_out','credit_note','adjustment','initial') NOT NULL,
  quantity DECIMAL(12,4) NOT NULL,
  unit_cost DECIMAL(12,4) NULL,
  reference_type VARCHAR(40) NULL,
  reference_id BIGINT NULL,
  user_id INT NULL,
  notes VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_stock_created (stock_id, created_at)
);
```

Hoy no existe historial de stock. Agregarlo permite conciliar inventario y explicar diferencias. Se puede implementar en fase 1 solo para compuestos/producción y extenderlo después.

### 4.3 Reglas de negocio

1. **Unidades**
   - La receta usa la unidad base del componente.
   - Si el componente no permite decimales, la cantidad requerida debe ser entera (por ejemplo, 1 bolsa).
   - La arena se maneja en m3 y admite decimales.
   - La cantidad del compuesto se maneja en su unidad de venta (bolsón, bolsita).

2. **Disponibilidad**
   - **Compuesto almacenado (caso principal):** la disponibilidad es su stock propio. La producción se valida contra los insumos.
   - **Compuesto derivado (opcional):**

     ```text
     requerido_por_unidad = cantidad_receta * (1 + merma/100)
     disponible = min( stock_componente / requerido_por_unidad )
     ```

     Si el compuesto se vende por unidad, se redondea hacia abajo. Si algún componente no permite decimales, también se redondea hacia abajo.

3. **Costo**
   - Costo del compuesto = suma(costo_componente * cantidad * (1 + merma/100)) + `extra_cost`.
   - **Compuesto almacenado:** el costo se calcula al registrar la producción y se congela en `sale_detail.cost` al vender.
   - **Compuesto derivado:** el costo se calcula al vender y se congela en `sale_detail.cost` y en `sale_detail_components.unit_cost`.
   - Si cambia el costo de un insumo, las ventas pasadas no se recalculan.
   - El precio de venta del compuesto es independiente; no se obliga a que sea la suma de los componentes.

4. **Stock negativo**
   - Por defecto, bloquear la venta si no hay disponibilidad.
   - Mantener `force_sale` solo con permiso y auditoría, igual que hoy.
   - Para compuestos almacenados, una venta forzada descuenta el terminado.
   - Para compuestos derivados, una venta forzada descuenta los insumos y puede dejarlos negativos.

5. **Compuestos anidados**
   - Fase 1: prohibir que un compuesto sea componente de otro. Un solo nivel.
   - Si más adelante se necesita, resolver recursivamente con detección de ciclos.

6. **Presentaciones**
   - Fase 1: no permitir presentaciones sobre compuestos. El compuesto se vende por su unidad.
   - Si se necesita un pack (por ejemplo, "2 bolsones"), se puede crear otro compuesto o agregar soporte después.
   - Las presentaciones de insumos (por ejemplo, "fardo de 100 bolsas") se convierten a unidad base al cargar la receta.

7. **Cambios de receta**
   - Afectan solo producciones y ventas futuras.
   - Para derivados, ventas y devoluciones usan el snapshot de `sale_detail_components`.
   - Para almacenados, la devolución repone el terminado; no depende de la receta actual.

8. **Visibilidad**
   - `is_sellable = 0` para insumos que no se venden (bolsas).
   - `is_purchasable = 0` para compuestos en general, salvo que se compren prearmados.
   - `visible` se mantiene para compatibilidad con la búsqueda actual; la UI de ventas debe usar `is_sellable`.

9. **Registro de producción**
   - Aunque la orden sea verbal, el sistema debe registrar el hecho (producto, cantidad, fecha y usuario) para consumir insumos y aumentar el terminado.
   - La acción se ejecuta desde el modal del producto (cantidad + botón "Producir"), no desde Ventas; sin impresión por ahora.
   - Ventas no auto-produce: si falta el terminado, muestra el aviso de stock insuficiente y sugiere producirlo.
   - Sin ese registro, el stock del terminado no se mueve y vuelve el problema actual de negativos.
   - La producción se puede registrar en el momento o al cierre del día; definir la operación.

### 4.4 Flujos

#### Venta de compuesto almacenado (fase 1, modo principal)

1. El carrito envía el compuesto como un producto normal: `stock_id` del compuesto y cantidad.
2. El backend valida que el compuesto sea `composite`, que tenga receta y que la cantidad sea válida.
3. Bloquea la fila del terminado con `SELECT ... FOR UPDATE`.
4. Verifica el stock del terminado. Si no alcanza, bloquea la venta (o permite `force_sale` con auditoría), muestra el aviso y sugiere producir desde el modal; no auto-produce.
5. Crea la venta y el detalle con `stock_id` = compuesto, `cost` = costo de producción congelado.
6. Descuenta el stock del terminado.
7. Registra auditoría y alertas de stock bajo.
8. Commit.

No se descuentan insumos en la venta: ya se consumieron al registrar la producción.

#### Producción (fase 1, registro simple)

1. Desde el modal del producto, el usuario ingresa la cantidad a producir y presiona "Producir" (la orden física puede ser verbal).
2. El sistema carga la receta y los stocks de los componentes.
3. Bloquea las filas de componentes con `SELECT ... FOR UPDATE` en orden de `id` para evitar deadlocks.
4. Valida que haya disponibilidad de cada componente.
5. Calcula el costo de producción.
6. Descuenta los insumos.
7. Incrementa el stock del terminado.
8. Registra la producción y los movimientos, con usuario y fecha.
9. Commit.

Si faltan insumos, el error debe indicar el componente y el faltante, por ejemplo:

```text
Stock insuficiente para producir "Arena Mediana BOLSON":
- Arena Mediana: disponible 0,500 m3, requerido 1,000 m3 (faltan 0,500 m3)
- Bolsa Bolsón: disponible 0 un, requerido 1 un (falta 1 un)
```

#### Venta de compuesto derivado (fase 2, opcional)

1. El carrito envía el compuesto como un producto normal: `stock_id` del compuesto y cantidad.
2. El backend carga el compuesto, su receta y los stocks de los componentes.
3. Bloquea las filas de componentes con `SELECT ... FOR UPDATE` en orden de `id` para evitar deadlocks.
4. Valida que haya disponibilidad de cada componente.
5. Calcula el costo unitario del compuesto.
6. Crea la venta y el detalle con `stock_id` = compuesto, `cost` = costo calculado.
7. Crea los registros de `sale_detail_components` con la cantidad consumida y el costo unitario de cada insumo.
8. Descuenta el stock de cada componente.
9. Registra auditoría y alertas de stock bajo.
10. Commit.

#### Compra

- Se compran insumos: arena, piedra, tierra, bolsas.
- `createFullPurchase` ya incrementa stock y actualiza costo; no requiere cambios de fondo.
- Ocultar compuestos del selector de productos (`is_purchasable = 0`), salvo que se compren prearmados.
- Si se compra un compuesto almacenado ya armado, tratarlo como producto simple y no consumir receta. Definir si el negocio lo permite.

#### Nota de crédito / devolución

- **Compuesto almacenado (caso principal):** reponer stock del terminado, no de los insumos.
- **Compuesto derivado:** reponer cada componente según `sale_detail_components`, en proporción a la cantidad devuelta. Si se devuelve toda la línea, se repone todo; si es parcial, se repone proporcionalmente.
- **Ventas antiguas:** las de terminados tienen `stock_id` y la nota de crédito ya repone el terminado; revisar el stock inicial. Las de derivados sin snapshot requieren ajuste manual, para no inventar consumos con una receta que pudo cambiar.
- Mantener el flag `reingresa_stock` por línea; si es `false`, no se repone nada.

#### Producción y venta en un paso (fase 2, opcional)

Si al vender un compuesto almacenado no hay stock, ofrecer "producir y vender" en un solo paso, registrando la producción y la venta en la misma transacción. No se implementa en fase 1; la fase 1 solo avisa y deriva al modal del producto.

#### Ajuste de inventario

- Compuesto almacenado (caso principal): se ajusta el terminado con auditoría; lo normal es registrar una producción, no editar el stock a mano.
- Compuesto derivado: se ajustan los insumos, no el compuesto. Bloquear la edición directa de `stocks.stock` para compuestos derivados.
- Hacer un inventario inicial antes de activar el módulo.

### 4.5 Frontend / UI

#### Formulario de producto

Agregar una solapa o sección "Insumos" (receta) cuando `product_type = composite`:

- Tipo: Simple / Compuesto.
- Modo de stock: Almacenado (por defecto) / Derivado.
- Se puede vender: sí/no.
- Se puede comprar: sí/no.
- Costo extra (mano de obra/overhead).
- Tabla de componentes:
  - producto componente (solo simples, no compuestos);
  - cantidad;
  - unidad (se toma del componente, solo lectura);
  - merma %;
  - costo unitario;
  - subtotal.
- Costo calculado y margen estimado.
- Stock propio (almacenado) o disponibilidad calculada (derivado), según el modo.
- Para compuestos almacenados, mostrar "Stock inicial" y el costo de producción; para derivados, ocultar "Stock inicial" y bloquear la edición de stock.
- Ocultar presentaciones para compuestos en fase 1.
- Sección "Producción" (solo compuestos almacenados):
  - campo numérico "Cantidad a producir";
  - botón "Producir";
  - vista previa de insumos requeridos y disponibilidad;
  - al confirmar, consume insumos, suma stock del terminado y registra usuario/fecha;
  - sin impresión por ahora.

#### Punto de venta

- Los compuestos aparecen en la búsqueda normal de productos (son filas de `stocks`), con un indicador "Compuesto".
- Mostrar stock propio si es almacenado; disponibilidad calculada si es derivado.
- Al agregar al carrito, mostrar el detalle de la receta: "Incluye 1 m3 Arena Mediana + 1 Bolsa Bolsón".
- Validar disponibilidad antes de agregar y al confirmar la venta.
- Si falta stock, informar qué producto o componente falta y cuánto.
- El motor de combos automáticos debe ignorar compuestos como ingredientes o impedir que un compuesto sea componente de un combo.
- Si el compuesto es derivado, no mostrar stock propio; mostrar "Disponible: N" calculado.
- Si es almacenado y no hay stock, mantener el aviso de stock insuficiente y sugerir producir desde el modal; no auto-producir ni mostrar un segundo aviso genérico.

#### Stock

- Columna "Tipo" (Simple/Compuesto).
- Para compuestos almacenados (caso principal): mostrar stock propio y costo de producción; la producción se registra desde el modal del producto.
- Para compuestos derivados: mostrar "Disponible" calculado en lugar del stock propio; el stock propio puede mostrarse como "—".
- Filtro "Compuestos" y "Insumos".
- Detalle del producto con receta, disponibilidad y últimos movimientos.
- Ocultar o deshabilitar la edición directa de stock para derivados.

#### Compras

- El selector de productos debe filtrar `is_purchasable = 1`.
- Los insumos (bolsas, arena) aparecen normalmente.
- Los compuestos no aparecen, salvo que se compren prearmados.
- Si se compra un insumo con presentación (fardo de bolsas), convertir a unidad base.

#### Notas de crédito

- Mostrar el compuesto como una línea.
- Al devolver, reponer terminado (almacenado, caso principal) o insumos (derivado).
- Si es derivado y la venta es antigua sin snapshot, mostrar una advertencia y permitir solo el ajuste manual.
- El PDF ya muestra el compuesto como un producto; no requiere cambios adicionales.

#### Reportes

- Ventas y rentabilidad: usar `sale_detail.cost` (ya incluye el costo del compuesto).
- Stock: valorizar insumos y compuestos almacenados; **no** valorizar compuestos derivados para no duplicar.
- Reporte "Disponibilidad de compuestos": stock de terminados (almacenados) y cuántos se pueden armar (derivados).
- Reporte "Producción registrada": qué se produjo, cuándo y con qué insumos.
- Reporte "Consumo de insumos": qué se consumió por ventas y producción.
- Alertas de stock bajo de insumos y de disponibilidad baja de compuestos.

### 4.6 Backend / API

Cambios principales:

- `GET /stock` y `GET /stock/:id`: incluir `product_type`, `stock_mode`, `available_stock`, `is_sellable`, `is_purchasable` y, opcionalmente, `components`.
- `GET /stock/barcode/:barcode`: si es compuesto, devolver receta y disponibilidad.
- `POST /stock` y `PUT /upstock/:id`: aceptar `components` y validar la receta en transacción.
- `POST /sales`: implementar la lógica de compuesto almacenado/derivado, con locks y snapshot de consumo para derivados.
- `POST /credit-notes`: reponer terminado o componentes según el modo y el snapshot disponible.
- `POST /purchases/full`: filtrar/validar que no se compren compuestos, salvo que se compren prearmados.
- `DELETE /sales/:id`: reponer stock (hoy no lo hace) y, si es compuesto, reponer terminado o componentes según el modo.
- `GET /stock/:id/availability`: opcional para consultas puntuales.
- `POST /production-orders` (fase 1, registro simple).
- `GET /production-orders` (fase 1, consulta).
- `GET /sync/...` o incluir la receta en el payload de stock para offline.

Validaciones importantes:

- No permitir ciclos en la receta.
- No permitir componentes duplicados.
- No permitir cantidades <= 0.
- No permitir componentes compuestos en fase 1.
- No permitir editar la receta de un compuesto con ventas en curso sin transacción.
- Bloquear filas de componentes antes de validar y descontar.

### 4.7 Modo offline

Hoy el modo offline no resuelve bien el stock:

- `updateLocalStock` solo intenta actualizar ítems con `item.tipo === 'producto'`, pero el payload usa `type` (`front/src/services/syncService.js:616`).
- No descuenta componentes de combos (comentario "TODO" en la línea 627).
- No existe una tabla local de recetas.

Propuesta:

1. Agregar un store Dexie `product_components` con índice por `parent_stock_id` y `component_stock_id`.
2. Sincronizar la receta junto con stock, presentaciones y combos.
3. Al vender offline:
   - si el compuesto es almacenado (caso principal), validar y descontar el stock local del terminado;
   - si es derivado, resolver la receta localmente, validar stock de componentes, descontar componentes en Dexie y guardar la venta pendiente con el snapshot de consumo.
4. Al sincronizar, el backend recalcula y valida con el stock real. Si el stock cambió y no alcanza, la venta queda rechazada; mostrar un aviso claro para resolverla (no perderla silenciosamente).
5. Definir una política de conflicto:
   - rechazar y pedir ajuste; o
   - permitir stock negativo con auditoría.
6. Si la receta cambió entre una producción offline y la sincronización, usar el snapshot enviado por el cliente o rechazar por versión. Para el tamaño de este negocio, lo más simple es que el backend use la receta actual y, si difiere, registrar la diferencia; a futuro, agregar `bom_version`.

La producción se registra preferentemente online. Si se hace offline, encolar el movimiento y validar los insumos al sincronizar.

También hay que corregir la actualización de stock local para productos simples, porque el chequeo actual por `tipo` no coincide con el payload.

### 4.8 Costos y rentabilidad

- Costo actual del sistema: último costo de compra (`stocks.cost`). No es un promedio ponderado.
- Para compuestos almacenados, el costo se calcula al registrar la producción y se usa como costo del terminado.
- Para compuestos derivados, el costo se calcula con los costos actuales de los insumos al momento de la venta.
- Si se quiere más precisión, evaluar costo promedio ponderado por insumo. No es indispensable para la fase 1, pero conviene definirlo.
- El informe de rentabilidad ya usa `sale_detail.cost`; con el costo congelado del compuesto, deja de necesitar la subconsulta de combos.
- Mostrar margen por compuesto en el formulario y en reportes.

---

## 5. Migración de datos existentes

### 5.1 Crear insumos faltantes

- "Bolsa Bolsón" (unidad, `is_sellable = 0`, `is_purchasable = 1`).
- "Bolsa Bolsita" (unidad, `is_sellable = 0`, `is_purchasable = 1`).
- Si hay distintas medidas de bolsa, crear una por medida.
- Recomendado: controlar su stock. Si el negocio prefiere no hacerlo, se pueden tratar como componente de costo sin stock, pero no se podrá saber cuántos bolsones se pueden armar.
- Verificar que "Arena Mediana" (106), "Piedra Triturada 6-19" (107) y "Tierra colorada" (120106) tengan la unidad base correcta.
- Revisar "Piedra Triturada 6-19": hoy está en Kilogramo; si se compra/vee por m3 o Tn, definir el factor de conversión o cambiar la unidad base.

### 5.2 Convertir los terminados existentes

No hace falta crear productos nuevos: se pueden reutilizar las filas actuales para conservar IDs, códigos, historial y precios.

Para cada terminado (por ejemplo 150109, 150108, 150112, 150113, 300106), usando el modo almacenado:

```sql
UPDATE stocks
SET product_type = 'composite',
    stock_mode = 'stocked',
    is_purchasable = 0
WHERE id = ...;
```

Luego cargar la receta en `product_components`. Como los bolsones se prearman, el modo principal es `stocked`. Si algún producto se arma al vender, usar `derived`.

Ventajas:

- Las ventas históricas siguen apuntando al mismo `stock_id`.
- Los reportes y la búsqueda por código siguen funcionando.
- No hay que migrar `sales_details`.

### 5.3 Inventario inicial

Antes de activar el módulo:

1. Contar físicamente arena, piedra, tierra y bolsas.
2. Contar bolsones/bolsitas ya armados, si hay.
3. Definir recetas reales con el dueño.
4. Ajustar el stock de insumos al conteo real con un movimiento de tipo `initial` y auditoría.
5. Para los terminados:
   - Modo almacenado (caso principal): cargar el stock físico contado de bolsones/bolsitas.
   - Modo derivado (si se usa para algún producto): llevar su stock a 0 y calcular la disponibilidad desde los insumos.
6. Registrar el stock inicial del terminado con un movimiento `initial` o `production_in`, para que quede trazabilidad.
7. Eliminar valores de relleno como el 999.999 de Tierra colorada BOLSON.

No conviene "arreglar" los negativos con un UPDATE silencioso: hay que dejar auditoría y explicación.

### 5.4 Ventas y notas de crédito antiguas

- Las ventas nuevas de compuestos derivados tendrán `sale_detail_components`; las de compuestos almacenados usarán el costo de producción.
- Las ventas viejas de terminados tienen `stock_id`; la nota de crédito ya repone el terminado. El problema es que el stock de base es irreal: si se hizo inventario inicial, definir si se permite reponer sobre el conteo.
- Para ventas viejas de compuestos derivados (si se migrara alguno), no hay snapshot: no reponer automáticamente y avisar que se ajuste a mano.
- Las notas de crédito ya emitidas no se modifican.

### 5.5 Despliegue

- Probar todo en `corralon_prod_test` con una copia de producción.
- Hacer backup antes de migrar producción.
- Aplicar migraciones y código en una ventana de mantenimiento.
- Si se quiere reducir riesgo, usar un flag `composite_products_enabled` para activar el comportamiento nuevo por producto o globalmente.
- Capacitar al personal para registrar la producción aunque la orden sea verbal.
- No aplicar cambios en producción hasta que el cliente apruebe la actualización y el inventario inicial.

---

## 6. Plan de implementación por fases

### Fase 0: definición de negocio (sin código)

- Definir qué productos son compuestos y cuáles insumos.
- Definir recetas exactas (cantidad de arena/piedra/tierra y bolsas por unidad).
- Confirmado: los bolsones/bolsitas se prearman y la orden es verbal. Definir si todos o solo algunos.
- Decidir si se controlan las bolsas como stock (recomendado).
- Unificar unidades (m3, kg, Tn, unidad).
- Hacer inventario inicial.

### Fase 1: compuestos almacenados + registro simple de producción (núcleo)

- Migraciones: columnas y tablas.
- Modelos y asociaciones.
- Backend:
  - alta/edición de receta;
  - venta con validación y descuento del terminado;
  - producción simple: consumo de insumos y alta del terminado;
  - nota de crédito;
  - compras (filtro de compuestos);
  - `deleteSale` con reposición;
  - endpoints de stock con disponibilidad.
- Frontend:
  - formulario de producto con receta;
  - POS con stock del terminado y detalle;
  - aviso de stock insuficiente en Ventas con sugerencia de producir;
  - sección "Producción" en el modal del producto (cantidad + botón "Producir");
  - sin impresión de comprobantes de producción por ahora;
  - stock con tipo/disponible;
  - compras filtradas;
  - notas de crédito.
- Offline:
  - store de recetas;
  - sync;
  - validación y descuento local;
  - política de conflictos.
- Reportes:
  - stock de terminados y disponibilidad de derivados;
  - producción registrada;
  - consumo de insumos;
  - costo/margen.
- Pruebas y migración de datos.

### Fase 2: compuestos derivados y producción avanzada

- `stock_mode = derived` para productos que se armen al vender.
- Producción avanzada (planificación, lotes, costos promedio).
- Devoluciones de derivados.
- Reportes de producción y merma.
- Opcional: "producir y vender" desde el POS.

### Fase 3: mejoras

- Historial completo de movimientos de stock.
- Costo promedio ponderado.
- Reportes avanzados de merma y rentabilidad por compuesto.
- Producción automática por demanda.

**Complejidad estimada:** media-alta. La fase 1 toca ventas, producción, compras, devoluciones, stock, offline y reportes; no es un cambio aislado. La fase 2 agrega complejidad operativa y debe evaluarse después de estabilizar la fase 1.

---

## 7. Pruebas y criterios de aceptación

### Pruebas funcionales

1. Producir 1 bolsón consume la cantidad configurada de arena y 1 bolsa, y genera 1 bolsón terminado.
2. Producir 2 bolsones consume el doble y genera 2 terminados.
3. Producir una bolsita consume la cantidad configurada de arena y 1 bolsita.
4. Si no hay bolsas, la producción se bloquea con un mensaje claro.
5. Si no hay arena, la producción se bloquea.
6. Vender 1 bolsón descuenta 1 del stock terminado, no vuelve a descontar arena ni bolsa.
7. Si no hay terminado, la venta se bloquea y se sugiere producir desde el modal; no se auto-produce. En fase 2 opcional se puede ofrecer "producir y vender".
8. Venta forzada: permite negativos y deja auditoría.
9. Venta de arena a granel y producción de bolsón comparten el mismo stock de arena.
10. Compra de arena incrementa el stock y actualiza el costo.
11. Compra de bolsas incrementa su stock.
12. Nota de crédito de compuesto almacenado repone el terminado, no los insumos.
13. Nota de crédito de compuesto derivado repone los insumos.
14. Nota de crédito parcial repone proporcionalmente.
15. Nota de crédito con `reingresa_stock = false` no repone.
16. Dos producciones simultáneas no sobreconsumen insumos.
17. Dos ventas simultáneas no sobrevenden terminado.
18. Venta offline descuenta el terminado; producción offline se sincroniza y valida.
19. Si el stock cambió y la venta/producción offline no se puede sincronizar, queda visible para resolver.
20. El reporte de rentabilidad usa el costo de producción congelado.
21. El stock derivado no se valoriza dos veces.
22. Producir desde el modal del producto consume insumos y suma stock del terminado.
23. Si falta el terminado en Ventas, se muestra un solo aviso de stock insuficiente con la sugerencia de producir.

### Pruebas de datos

- Migración sobre `corralon_prod_test` sin pérdida de ventas, compras, notas de crédito ni presupuestos.
- IDs, códigos de barras y nombres de productos existentes se conservan.
- Stock inicial coincide con el conteo físico.
- No quedan stocks negativos inexplicables.

---

## 8. Riesgos y decisiones abiertas

### Riesgos

- **Definición de recetas:** si las cantidades no son exactas, el stock seguirá sin cerrar. Es el dato más importante.
- **Unidades:** mezclar m3, kg, Tn y unidad puede producir errores. Hay que unificar antes de cargar recetas.
- **Inventario inicial:** sin conteo físico, la migración no sirve.
- **Offline:** una venta offline puede quedar sin stock al sincronizar; hay que definir la política.
- **Cambios de receta:** si cambian seguido, el snapshot de consumo protege el historial, pero la disponibilidad futura cambia.
- **Adopción:** el personal debe cargar compras de insumos y registrar la producción (aunque la orden sea verbal); si no, el stock se desactualiza.
- **Rendimiento:** calcular disponibilidad en cada consulta es barato para pocos compuestos; si crece, se puede cachear.

### Decisiones que necesita el negocio

1. **Confirmado:** los bolsones y bolsitas se prearman; la orden de producción es verbal.
2. **Pendiente:** ¿cuánta arena/piedra/tierra lleva exactamente cada bolsón y cada bolsita?
3. **Pendiente:** hoy no se controlan las bolsas; ¿se incorpora el control de stock? (recomendado).
4. ¿Se vende arena a granel del mismo stock que se usa para los bolsones? (Hoy existe "Arena Mediana" a granel).
5. ¿Hay merma? ¿Qué porcentaje?
6. ¿Qué otros productos compuestos hay además de arena, piedra, tierra y carbón?
7. **Confirmado:** se quiere stock físico de terminados (se prearman). ¿Se controla por unidad o por lote?
8. ¿Cómo se cargan hoy las compras de arena y bolsas?
9. ¿Se permite forzar ventas sin stock? ¿Quién lo autoriza?
10. ¿Se van a unificar las presentaciones a granel (3 m3, 6 m3) como presentaciones del producto base?
11. ¿La piedra se compra/vende por kg, m3 o Tn? ¿Qué factor de conversión se usa?
12. ¿Qué hacemos con las devoluciones de ventas antiguas?
13. **Confirmado:** la producción se registra desde el modal del producto; definir quién la carga y en qué momento (al producir o al cierre del día).
14. ¿La producción se registra por unidad o por lote?
15. **Confirmado:** no hay impresión de comprobantes de producción por ahora.
16. **Confirmado:** Ventas no auto-produce; mantiene el aviso de stock insuficiente y sugiere producir.

---

## 9. Recomendación

1. **No usar los combos actuales** para representar bolsones. Son promociones automáticas y no cubren stock, costos, devoluciones ni offline.
2. **Implementar productos compuestos con receta** en `stocks` + `product_components`, empezando por **compuestos almacenados con registro simple de producción**.
3. **Registrar la producción aunque la orden sea verbal**, desde el modal del producto con cantidad + botón "Producir" (sin impresión). Sin ese registro el stock del terminado no se mueve.
4. **Registrar el consumo de producción** en `production_order_components` y congelar el costo del terminado.
5. **Validar y bloquear stock de insumos y terminado** en la misma transacción, con locks.
6. **Migrar los terminados existentes** reutilizando sus IDs y cargando recetas; hacer inventario inicial y llevar los negativos a valores reales.
7. **Crear los insumos de bolsas y controlar su stock** (recomendado), para saber cuántos bolsones se pueden armar y costear correctamente.
8. **Actualizar POS, stock, producción, compras, notas de crédito, offline y reportes** en la misma fase.
9. **Dejar los compuestos derivados y la producción avanzada para una fase 2**; la fase 1 debe resolver el prearmado real.

Un buen piloto es implementar primero **Arena Mediana BOLSON** y **Arena Mediana en BOLSITA**, validar el circuito completo (compra de arena y bolsas, registro de producción, venta, devolución, inventario) y luego replicarlo a piedra, tierra y carbón.

Documento actualizado el 26/11/2026 con la implementación de la fase 1 en la copia local; la publicación a producción queda pendiente de aprobación.

---

## 10. Implementación fase 1 (26/11/2026)

### 10.1 Base de datos

Migración `back/migrations/20261126_product_composites.sql`, aplicada en `corralon_prod_test`:

- `stocks`: `product_type` (`simple`/`composite`), `stock_mode` (`stocked`/`derived`), `is_sellable`, `is_purchasable`, `extra_cost`.
- `product_components`: receta por producto compuesto, con cantidad y merma.
- `production_orders`: cabecera de producción (cantidad, stock antes/después, costo total, costo unitario, usuario, notas).
- `production_order_components`: snapshot de insumos consumidos.
- Permiso `accion_producir_producto`, asignado a roles 1 y 2.

No se aplicó nada en TiDB producción.

### 10.2 Backend

- `back/Models/ProductComponentModel.js`, `ProductionOrderModel.js` y `ProductionOrderComponentModel.js`.
- `back/Models/StocksModel.js` y `back/database/associations.js` actualizados.
- `back/services/productComponentService.js`: normalización/validación de receta, reemplazo, requisitos, merma, disponibilidad y redondeos.
- `back/controllers/productionController.js`: `produceComposite` y `getProductionOrders`.
- `back/routes/routes.js`: `POST /stock/:id/produce` y `GET /production-orders`, con permiso `accion_producir_producto` o `accion_editar_producto`.
- `back/controllers/Controller.js`:
  - `createStocks`/`updateStock` validan y guardan receta.
  - `getStock`/`getStocks`/`getProductByBarcode` devuelven componentes y filtran `sellable`/`purchasable`.
  - `createSale` bloquea productos no vendibles, derivados y compuestos sin receta.
  - `createFullPurchase` bloquea productos no comprables.
  - `deleteSale` repone stock de productos y componentes de combos en transacción, y bloquea ventas con notas de crédito.
  - `deleteStock` bloquea productos con órdenes de producción o usados como insumo.

La producción usa locks, valida stock de insumos, descuenta componentes, suma terminado, calcula costo ponderado con `extra_cost`, guarda snapshot y audita.

### 10.3 Frontend

- `ProductModalContent.jsx`: receta editable, merma, costo extra, checkboxes de venta/compra, producción con cantidad + botón y refresco de stock.
- `StockManager.jsx`: columna Tipo y `onProduced`.
- `PurchasesManager.jsx`: búsqueda y barcode con `purchasable=true`.
- `Ventas.jsx`: búsqueda y barcode con `sellable=true`; aviso de stock insuficiente enriquecido con receta y sugerencia de producir.
- `offlineDB.js` v8 con `product_components`; `syncService.js` sincroniza receta y descuenta stock local; `useQuery.js` filtra `sellable`/`purchasable` y respeta `unpaginated`.

### 10.4 Pruebas realizadas

- `back`: `npm test` 12/12.
- `front`: `npm run build` OK (13.788 módulos; warning de chunk >500 kB).
- Prueba API local: alta de insumo y compuesto, producción de 5 unidades (stock 5, costo 125, insumo 89), error 400 por stock insuficiente, venta de 2 (stock 3), eliminación de venta (stock 5), venta de no vendible 400, compra de no comprable 400, actualización de receta y conversión a simple. Datos de prueba eliminados.

### 10.5 Pendiente

- Aprobar y aplicar la migración en TiDB producción.
- Cargar recetas reales y unificar unidades (m3/kg/Tn/unidad).
- Definir control de stock de bolsas.
- Validar el circuito en producción con inventario inicial.
- Fase 2: compuestos derivados, producción avanzada y “Producir y vender”.

---

## 11. Referencias de código relevantes

- `back/migrations/20261126_product_composites.sql`: migración fase 1.
- `back/Models/StocksModel.js`: campos de producto compuesto.
- `back/Models/ProductComponentModel.js`, `ProductionOrderModel.js`, `ProductionOrderComponentModel.js`: receta y producción.
- `back/Models/ComboModel.js` y `back/Models/ComboItemModel.js`: combos actuales (promociones, no BOM).
- `back/Models/ProductPresentationsModel.js`: presentaciones.
- `back/services/productComponentService.js`: validación de receta y requisitos.
- `back/controllers/productionController.js`: `produceComposite` y `getProductionOrders`.
- `back/controllers/Controller.js:2640`: `createSale` con validación de compuestos.
- `back/controllers/Controller.js:938`: `createFullPurchase` con `is_purchasable`.
- `back/controllers/Controller.js:1751`: `updateStock` con receta.
- `back/controllers/Controller.js:3359`: `deleteSale` con reposición de stock.
- `back/controllers/creditNoteController.js:175`: reposición de stock en notas de crédito.
- `front/src/styledComponents/ProductModalContent.jsx`: receta y producción.
- `front/src/components/StockManager.jsx`: columna Tipo y refresco tras producir.
- `front/src/components/PurchasesManager.jsx`: filtro `purchasable`.
- `front/src/components/Ventas.jsx`: filtro `sellable` y aviso de compuesto.
- `front/src/functions/salesLogic.js`: detección de faltantes de stock.
- `front/src/services/syncService.js`: sincronización de recetas y stock local.
- `front/src/hooks/useQuery.js`: filtros offline de stock.
- `front/src/db/offlineDB.js`: versión 8 con `product_components`.
