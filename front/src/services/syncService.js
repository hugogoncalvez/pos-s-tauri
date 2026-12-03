import { db, getLastSyncTime, setLastSyncTime, addLocalPendingTicket, closeLocalPendingTicket, syncServerTicketsToLocal, updateLocalPendingTicket, addLocalComanda, updateLocalComandaStatus, updateLocalComanda, closeLocalComanda, syncServerComandasToLocal } from '../db/offlineDB';
import { Api } from '../api/api';

class SyncService {
  constructor() {
    this.isSyncing = false;
    this.MAX_RETRIES = 3; // Máximo número de reintentos para una venta fallida
    this.referenceSyncTtlMs = 30 * 60 * 1000;
    this.queryClient = null; // Para invalidar queries de React Query
  }

  // Método para inyectar el queryClient desde la app
  setQueryClient(client) {
    this.queryClient = client;
  }



  /**
   * Carga todos los datos maestros desde el servidor y los guarda en IndexedDB.
   * Esta es la principal función de sincronización descendente.
   */
  async loadReferenceData(userId, { force = false } = {}) {
    if (!userId) return false; // No hacer nada si no hay ID de usuario

    if (this.isSyncing) {
      //console.log('Sincronización ya en progreso.');
      return false;
    }
    this.isSyncing = true;

    //console.log('📥 Cargando datos de referencia...');

    try {
      if (!force) {
        const lastSync = await getLastSyncTime();
        if (lastSync && Date.now() - lastSync < this.referenceSyncTtlMs) {
          return false;
        }
      }

      // 1. Obtener todos los datos en paralelo, pero en lotes más pequeños
      const [stockRes, categoriesRes, customersRes, promotionsRes, combosRes] = await Promise.all([
        Api.get('/stock?limit=10000'),
        Api.get('/category'),
        Api.get('/customers'),
        Api.get('/promotions'),
        Api.get('/combos'),
      ]);

      const [paymentMethodsRes, activeCashSessionRes, elementsRes, themeSettingsRes, unitsRes] = await Promise.all([
        Api.get('/payment'),
        Api.get(`/cash-sessions/active/${userId}`),
        Api.get('/elements'),
        Api.get('/theme'),
        Api.get('/units')
      ]);

      // 2. Limpiar tablas antiguas y guardar los nuevos datos en una transacción atómica
      await db.transaction('rw', [
        db.stock, db.presentations, db.product_components, db.categories, db.customers,
        db.promotions, db.combos, db.payment_methods, db.active_cash_session,
        db.elements, db.theme_settings, db.units // <--- ADD db.units
      ], async () => {
        // Limpiar datos viejos
        await Promise.all([
          db.stock.clear(),
          db.presentations.clear(),
          db.product_components.clear(),
          db.categories.clear(),
          db.customers.clear(),
          db.promotions.clear(),
          db.combos.clear(),
          db.payment_methods.clear(),
          db.active_cash_session.clear(), // <--- AÑADIDO: Limpiar sesión activa vieja
          db.elements.clear(), // <--- Nuevo
          db.theme_settings.clear(),
          db.units.clear() // <--- ADD db.units.clear()
        ]);

        // Extraer datos de la respuesta de la API
        const stockData = stockRes.data.products || [];
        const categoriesData = Array.isArray(categoriesRes.data) ? categoriesRes.data : [];
        const customersData = Array.isArray(customersRes.data) ? customersRes.data : [];
        const promotionsData = Array.isArray(promotionsRes.data) ? promotionsRes.data : [];
        const combosData = Array.isArray(combosRes.data) ? combosRes.data : [];
        const paymentMethodsData = Array.isArray(paymentMethodsRes.data) ? paymentMethodsRes.data : [];
        const elementsData = Array.isArray(elementsRes.data) ? elementsRes.data : []; // <--- Nuevo
        const themeSettingsData = themeSettingsRes.data;
        const unitsData = Array.isArray(unitsRes.data) ? unitsRes.data : []; // <--- ADD unitsData

        // Extraer y guardar stock y presentaciones
        const allPresentations = [];
        const allProductComponents = [];
        stockData.forEach(product => {
          if (product.presentations && product.presentations.length > 0) {
            product.presentations.forEach(pres => {
              allPresentations.push({ ...pres, stock_id: product.id });
            });
          }
          if (product.components && product.components.length > 0) {
            product.components.forEach(component => {
              allProductComponents.push({
                ...component,
                parent_stock_id: product.id
              });
            });
          }
        });

        await db.stock.bulkPut(stockData);
        if (allPresentations.length > 0) {
          await db.presentations.bulkPut(allPresentations);
        }
        if (allProductComponents.length > 0) {
          await db.product_components.bulkPut(allProductComponents);
        }

        // Guardar resto de los datos
        await db.categories.bulkPut(categoriesData);
        await db.customers.bulkPut(customersData);
        await db.promotions.bulkPut(promotionsData);
        await db.combos.bulkPut(combosData);
        await db.payment_methods.bulkPut(paymentMethodsData);
        await db.elements.bulkPut(elementsData); // <--- Nuevo
        await db.units.bulkPut(unitsData); // <--- ADD db.units.bulkPut(unitsData)

        // Guardar la sesión de caja activa
        if (activeCashSessionRes.data && activeCashSessionRes.data.session) {
          await db.active_cash_session.put(activeCashSessionRes.data.session);
        }

        // Guardar la configuración del tema
        if (themeSettingsData) {
          // Asegurarse de que tenga un ID fijo para poder recuperarlo fácilmente
          await db.theme_settings.put({ id: 1, ...themeSettingsData }); // <--- Nuevo
        }
      });

      // 3. Actualizar la marca de tiempo de la sincronización
      await setLastSyncTime(Date.now());

      // Limpiar cualquier venta pendiente ya sincronizada después de una carga exitosa de datos de referencia
      await this.clearPendingSales(userId);

      //console.log('✅ Datos de referencia cargados exitosamente.');

      return true;

    } catch (error) {
      console.error('❌ Error cargando datos de referencia:', error);

      return false;
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * Guarda una venta. Funciona tanto online como offline.
   * 1. Siempre guarda la venta en la cola local `pending_sales`.
   * 2. Si hay conexión, intenta sincronizarla inmediatamente.
   * 3. Actualiza el stock en la base de datos local.
   * @param {object} saleData - Los datos de la venta.
   * @param {boolean} isOnline - El estado de la conexión.
   * @returns {Promise<object>} - Un objeto con el resultado de la operación.
   */
  async saveSale(saleData, isOnline) {
    const timestamp = Date.now();
    let sessionId = -1; // ID provisional para ventas offline

    try {
      const activeCashSessionLocal = await db.active_cash_session.toCollection().first();
      if (activeCashSessionLocal && activeCashSessionLocal.id) {
        sessionId = activeCashSessionLocal.id;
      }
    } catch (e) {
      console.warn('[SyncService] No se pudo leer active_cash_session local:', e);
    }

    // Si estamos online y no hemos podido obtener un sessionId válido de la DB local,
    // significa que no hay una sesión activa para esta venta online.
    if (isOnline && sessionId === -1) {
      console.error('No hay una sesión de caja activa para registrar la venta en modo online.');
      throw new Error('No hay una sesión de caja activa online.');
    }

    const saleToQueue = {
      ...saleData,
      timestamp,
      synced: 0,
      server_id: null,
      cash_session_id: sessionId, // Usar el ID de sesión correspondiente
      user_id: saleData.user_id, // Add user_id
      retryCount: 0, // Inicializar contador de reintentos
      lastError: null, // Inicializar último error
    };

    // 1. Siempre guardar localmente PRIMERO
    const localId = await db.pending_sales.add(saleToQueue);
    //console.log(`[SyncService] 🛍️ Venta guardada localmente con ID: ${localId}. Estado online: ${isOnline}`);

    // 2. Actualizar el stock local inmediatamente
    await this.updateLocalStock(saleData.tempValues);

    // 3. Si hay conexión, intentar sincronizar inmediatamente (si la sesión es válida)
    if (isOnline && sessionId !== -1) {
      try {
        //console.log(`🔄 Intentando sincronización inmediata para la venta ${localId}...`);
        const response = await Api.post('/sales', saleData);

        await db.pending_sales.update(localId, {
          synced: 1,
          server_id: response.data.id
        });

        // Invalidar queries para refrescar la UI
        if (this.queryClient) {
          //console.log(`[SyncService] Invalidando caché para la sesión: ${sessionId}`);
          await this.queryClient.invalidateQueries(['activeCashSession', saleData.user_id]);
          await this.queryClient.invalidateQueries(['sessionDetails', sessionId]);
        }

        //console.log(`[SyncService] ✅ Venta ${localId} sincronizada inmediatamente (ID Servidor: ${response.data.id})`);

        return { success: true, id: response.data.id, localId, synced: true };
      } catch (error) {
        console.error(`[SyncService] ⚠️ Error en la sincronización inmediata de la venta ${localId}. Queda pendiente.`, error);

        return { success: true, localId, synced: false, error: 'Error en la sincronización inmediata' };
      }
    }

    // Si estamos offline, la operación ya es un éxito a nivel local
    //console.log(`[SyncService] 💾 Venta ${localId} guardada localmente, pendiente de sincronización.`);

    return { success: true, localId, synced: false };
  }

  async savePendingTicket(ticketData, isOnline, localId = null) { // Added localId parameter
    const { name, ticket_data, user_id } = ticketData; // Destructure for easier access

    if (localId) { // This is an update operation
      // Fetch the ticket from local DB to get its server_id
      const localTicket = await db.pending_tickets.get(localId);
      if (!localTicket || !localTicket.server_id) {
        // If server_id is missing for an online update, it means the ticket was never synced.
        // Treat it as a creation for the server, but update local ticket with server_id.
        console.warn(`[SyncService] ⚠️ Ticket ${localId} no tiene server_id para actualizar online. Intentando crear uno nuevo en el servidor.`);
        // Fallback to create logic for server, but update local ticket
        const createResponse = await Api.post('/pending-tickets', { name, ticket_data, cash_session_id: ticketData.cash_session_id, user_id });
        const newServerTicket = createResponse.data.ticket;
        await db.pending_tickets.update(localId, {
          server_id: newServerTicket.id,
          data: newServerTicket,
          sync_status: 'synced'
        });
        return { success: true, synced: true, id: newServerTicket.id, localId };
      }
      const serverId = localTicket.server_id;

      if (isOnline) {
        try {
          const response = await Api.put(`/pending-tickets/${serverId}`, { name, ticket_data }); // Use serverId for update
          const serverTicket = response.data.ticket;
          //console.log(`[SyncService] 🎫 Ticket pendiente ${localId} actualizado en el servidor (ID: ${serverTicket.id})`);

          // Update local DB as synced
          await db.pending_tickets.update(localId, {
            server_id: serverTicket.id,
            data: serverTicket,
            sync_status: 'synced'
          });
          //console.log(`[SyncService] 💾 Ticket pendiente ${localId} actualizado localmente como sincronizado.`);

          return { success: true, synced: true, id: serverTicket.id, localId };

        } catch (error) {
          console.error(`[SyncService] ⚠️ Error actualizando el ticket pendiente ${localId} en el servidor. Marcando para actualización local.`, error);
          // Fallback: update locally as 'updated'
          await updateLocalPendingTicket(localId, name, ticket_data); // Use new update function
          return { success: true, synced: false, localId, error: 'Error en la sincronización' };
        }
      } else {
        // Offline update
        await updateLocalPendingTicket(localId, name, ticket_data); // Use new update function
        //console.log(`[SyncService] 💾 Ticket pendiente ${localId} actualizado localmente.`);
        return { success: true, synced: false, localId };
      }
    } else { // This is a create operation (existing logic)
      if (isOnline) {
        try {
          const response = await Api.post('/pending-tickets', ticketData);
          const serverTicket = response.data.ticket;
          //console.log(`[SyncService] 🎫 Ticket pendiente enviado al servidor (ID: ${serverTicket.id})`);

          // Also save it to the local DB as synced
          const newSyncedTicket = {
            server_id: serverTicket.id,
            data: serverTicket,
            sync_status: 'synced'
          };
          await db.pending_tickets.add(newSyncedTicket);
          //console.log(`[SyncService] 💾 Ticket pendiente ${serverTicket.id} guardado localmente como sincronizado.`);

          return { success: true, synced: true, id: serverTicket.id };

        } catch (error) {
          console.error('[SyncService] ⚠️ Error enviando el ticket pendiente al servidor. Guardando localmente como fallback.', error);
          // Fallback: save locally as 'created'
          const newLocalId = await addLocalPendingTicket(ticketData);
          return { success: true, synced: false, localId: newLocalId, error: 'Error en la sincronización' };
        }
      } else {
        // When offline, save it locally with 'created' status.
        const newLocalId = await addLocalPendingTicket(ticketData);
        //console.log(`[SyncService] 💾 Ticket pendiente guardado localmente con ID: ${newLocalId}.`);
        return { success: true, synced: false, localId: newLocalId };
      }
    }
  }

  async deletePendingTicket(ticket, isOnline) {
    if (isOnline) {
      try {
        // If the ticket has a server_id, delete it from the server.
        if (ticket.server_id) {
          await Api.delete(`/pending-tickets/${ticket.server_id}`);
        }
        // Regardless, we remove it from the local DB immediately for UI consistency.
        await db.pending_tickets.delete(ticket.local_id);
        //console.log(`[SyncService] 🗑️ Ticket ${ticket.local_id} eliminado del servidor y localmente.`);
        return { success: true, synced: true };
      } catch (error) {
        console.error('[SyncService] ⚠️ Error eliminando ticket en modo online. Marcando para eliminación local.', error);
        await closeLocalPendingTicket(ticket.local_id);
        return { success: true, synced: false, error: 'Error en la sincronización' };
      }
    } else {
      // If offline, just mark for deletion.
        await closeLocalPendingTicket(ticket.local_id);
        //console.log(`[SyncService] 💾 Ticket ${ticket.local_id} marcado para eliminación local.`);
        return { success: true, synced: false };
      }
  }

  // --- MÉTODOS PARA COMANDAS ---
  // La UI siempre trabaja con forma Dexie { local_id, server_id, status, data, sync_status }
  // pero estos helpers también aceptan forma servidor { id, name, ... } por compatibilidad.

  getComandaServerId(comanda) {
    if (!comanda || typeof comanda !== 'object') return null;
    return comanda.server_id ?? comanda.data?.id ?? comanda.raw?.id ?? comanda.id ?? null;
  }

  async getComandaLocalId(comanda) {
    if (!comanda || typeof comanda !== 'object') return null;
    if (comanda.local_id) return comanda.local_id;
    const serverId = this.getComandaServerId(comanda);
    if (serverId) {
      const found = await db.comandas.where('server_id').equals(serverId).first();
      if (found) return found.local_id;
    }
    return null;
  }

  async saveComanda(comandaData, isOnline) {
    // Sanitizar payload: nombre requerido, ids numéricos o null
    const payload = { ...(comandaData || {}) };
    if (typeof payload.name === 'string') payload.name = payload.name.trim();
    const uid = Number(payload.user_id);
    payload.user_id = Number.isInteger(uid) && uid > 0 ? uid : null;
    const sid = payload.cash_session_id;
    if (typeof sid === 'string' && !/^\d+$/.test(sid)) {
      payload.cash_session_id = null;
    } else if (sid !== null && sid !== undefined) {
      const n = Number(sid);
      payload.cash_session_id = Number.isInteger(n) && n > 0 ? n : null;
    } else {
      payload.cash_session_id = null;
    }
    if (payload.comanda_data && typeof payload.comanda_data === 'object') {
      if (!payload.comanda_data.name && payload.name) payload.comanda_data.name = payload.name;
      if (!payload.comanda_data.createdAt) payload.comanda_data.createdAt = new Date().toISOString();
    }

    if (isOnline) {
      try {
        const response = await Api.post('/comandas', payload);
        const serverComanda = response.data;
        // Guardar/actualizar copia local como synced (evitar duplicados por server_id)
        const existing = serverComanda?.id
          ? await db.comandas.where('server_id').equals(serverComanda.id).first()
          : null;
        if (existing) {
          await db.comandas.update(existing.local_id, {
            status: serverComanda.status || 'pendiente',
            data: serverComanda,
            sync_status: 'synced'
          });
        } else {
          await db.comandas.add({
            server_id: serverComanda.id,
            status: serverComanda.status || payload.status || 'pendiente',
            data: serverComanda,
            sync_status: 'synced'
          });
        }
        return { success: true, synced: true, comanda: serverComanda };
      } catch (error) {
        console.error('[SyncService] ⚠️ Error enviando comanda al servidor. Guardando localmente.', error);
        const newLocalId = await addLocalComanda(payload);
        return { success: true, synced: false, localId: newLocalId };
      }
    } else {
      const newLocalId = await addLocalComanda(payload);
      return { success: true, synced: false, localId: newLocalId };
    }
  }

  async updateComandaStatus(comanda, newStatus, isOnline) {
    const serverId = this.getComandaServerId(comanda);
    const localId = await this.getComandaLocalId(comanda);

    if (isOnline && serverId) {
      try {
        const res = await Api.put(`/comandas/${serverId}/status`, { status: newStatus });
        const updatedServer = res.data?.comanda || null;
        if (localId) {
          await db.comandas.update(localId, {
            status: newStatus,
            ...(updatedServer ? { data: updatedServer } : {}),
            sync_status: 'synced'
          });
          // Dexie no soporta 'data.status' path en update directo; actualizar objeto completo
          if (!updatedServer) {
            const current = await db.comandas.get(localId);
            if (current?.data && typeof current.data === 'object') {
              await db.comandas.update(localId, {
                data: { ...current.data, status: newStatus }
              });
            }
          }
        }
        return { success: true, synced: true };
      } catch (error) {
        console.error('[SyncService] ⚠️ Error actualizando estado de comanda en el servidor.', error);
        if (localId) {
          if (newStatus === 'facturada' || newStatus === 'cancelada') await closeLocalComanda(localId);
          else await updateLocalComandaStatus(localId, newStatus);
        }
        return { success: true, synced: false };
      }
    } else {
      if (localId) {
        if (newStatus === 'facturada' || newStatus === 'cancelada') await closeLocalComanda(localId);
        else await updateLocalComandaStatus(localId, newStatus);
      }
      return { success: true, synced: false };
    }
  }

  /**
   * Actualiza contenido de una comanda (nombre/estado/comanda_data, p. ej. agregar ítems).
   * Usa PUT /comandas/:id online; offline fusiona en Dexie para sincronizar luego.
   */
  async updateComanda(comanda, patch = {}, isOnline) {
    const serverId = this.getComandaServerId(comanda);
    const localId = await this.getComandaLocalId(comanda);
    const cleanPatch = {};
    if (patch.name !== undefined) cleanPatch.name = patch.name;
    if (patch.status !== undefined) cleanPatch.status = patch.status;
    if (patch.comanda_data !== undefined) cleanPatch.comanda_data = patch.comanda_data;

    if (isOnline && serverId) {
      try {
        const res = await Api.put(`/comandas/${serverId}`, cleanPatch);
        const updatedServer = res.data?.comanda || null;
        if (localId) {
          const upd = { sync_status: 'synced' };
          if (updatedServer) {
            upd.data = updatedServer;
            upd.status = updatedServer.status;
          } else {
            if (cleanPatch.status) upd.status = cleanPatch.status;
            const current = await db.comandas.get(localId);
            if (current?.data && typeof current.data === 'object') {
              upd.data = { ...current.data, ...cleanPatch };
            }
          }
          await db.comandas.update(localId, upd);
        }
        return { success: true, synced: true, comanda: updatedServer };
      } catch (error) {
        console.error('[SyncService] ⚠️ Error actualizando comanda en el servidor. Guardando localmente.', error);
        if (localId) await updateLocalComanda(localId, cleanPatch);
        return { success: true, synced: false };
      }
    } else {
      if (localId) await updateLocalComanda(localId, cleanPatch);
      return { success: true, synced: false };
    }
  }

  async deleteComanda(comanda, isOnline) {    const serverId = this.getComandaServerId(comanda);
    const localId = await this.getComandaLocalId(comanda);

    if (isOnline && serverId) {
      try {
        await Api.delete(`/comandas/${serverId}`);
        if (localId) await db.comandas.delete(localId);
        else await db.comandas.where('server_id').equals(serverId).delete();
        return { success: true, synced: true };
      } catch (error) {
        console.error('[SyncService] ⚠️ Error al eliminar comanda en el servidor.', error);
        if (localId) await closeLocalComanda(localId);
        return { success: true, synced: false };
      }
    } else {
      if (localId) await closeLocalComanda(localId);
      return { success: true, synced: false };
    }
  }

  async syncPendingComandas(onProgress) {
    if (this.isSyncing) {
      console.warn('[SyncService] Sync already in progress, skipping comandas sync.');
      return { synced: 0, failed: 0, alreadySyncing: true };
    }
    try {
      this.isSyncing = true;
      const toSync = await db.comandas.where('sync_status').notEqual('synced').toArray();
      const total = toSync.length;
      if (total === 0) return { synced: 0, failed: 0 };
      let synced = 0, failed = 0;
      for (let i = 0; i < toSync.length; i++) {
        const c = toSync[i];
        if (onProgress) onProgress({ current: i + 1, total });
        try {
          if (c.sync_status === 'created') {
            const payload = c.data || {};
            const res = await Api.post('/comandas', payload);
            const serverComanda = res.data;
            await db.comandas.update(c.local_id, {
              server_id: serverComanda.id,
              status: serverComanda.status || c.status,
              data: serverComanda,
              sync_status: 'synced'
            });
          } else if (c.sync_status === 'updated') {
            if (c.server_id) {
              // Enviar contenido completo (nombre/estado/comanda_data), no solo el estado,
              // porque un 'updated' puede ser por ítems agregados offline.
              const d = c.data && typeof c.data === 'object' ? c.data : {};
              await Api.put(`/comandas/${c.server_id}`, {
                name: d.name,
                status: c.status || d.status,
                comanda_data: d.comanda_data
              });
              await db.comandas.update(c.local_id, { sync_status: 'synced' });
            }
          } else if (c.sync_status === 'deleted') {
            if (c.server_id) await Api.delete(`/comandas/${c.server_id}`);
            await db.comandas.delete(c.local_id);
          }
          synced++;
        } catch (e) {
          console.error(`❌ Error sincronizando comanda local ${c.local_id}.`, e);
          failed++;
        }
      }
      return { synced, failed };
    } finally {
      this.isSyncing = false;
    }
  }

  async syncAllComandas() {
    if (this.isSyncing) {
      console.warn('[SyncService] Sync already in progress, skipping full comandas sync-down.');
      return;
    }
    this.isSyncing = true;
    try {
      const res = await Api.get('/comandas');
      await syncServerComandasToLocal(res.data || []);
    } catch (error) {
      console.error('[SyncService] ❌ Error during full sync of comandas:', error);
    } finally {
      this.isSyncing = false;
    }
  }

  async saveCashMovement(movementData, isOnline) {
    const timestamp = Date.now();
    let localSession = null;
    try {
      localSession = await db.active_cash_session.toCollection().first();
    } catch (e) {
      console.warn('[SyncService] No se pudo leer la sesión de caja local.', e);
      throw new Error('No hay una sesión de caja activa localmente para registrar el movimiento.');
    }

    if (!localSession || !localSession.id) {
      throw new Error('No hay una sesión de caja activa para registrar el movimiento.');
    }

    const movementToQueue = {
      ...movementData,
      timestamp,
      cash_session_id: localSession.id,
      user_id: localSession.user_id, // Or get from movementData if available
      synced: 0,
      server_id: null,
      retryCount: 0,
      lastError: null,
    };

    const localId = await db.pending_cash_movements.add(movementToQueue);
    //console.log(`[SyncService] 💸 Movimiento de caja guardado localmente con ID: ${localId}.`);

    return { success: true, localId, synced: false };
  }

  /**
   * Actualiza el stock de los productos en IndexedDB después de una venta.
   * @param {Array<object>} items - Los items de la venta.
   */
  async updateLocalStock(items) {
    for (const item of items) {
      const itemType = item.type || item.tipo;
      const quantity = Number(item.quantity_for_stock_deduction ?? item.quantity ?? 0);
      if (!Number.isFinite(quantity) || quantity <= 0) continue;

      if ((itemType === 'product' || itemType === 'producto') && item.stock_id) {
        try {
          await db.stock.where('id').equals(Number(item.stock_id)).modify(product => {
            product.stock = Number(product.stock) - quantity;
          });
          if (item.is_refill && item.refill_component_id) {
            const refillQuantity = Number(item.refill_quantity ?? quantity);
            if (Number.isFinite(refillQuantity) && refillQuantity > 0) {
              await db.stock.where('id').equals(Number(item.refill_component_id)).modify(product => {
                product.stock = Number(product.stock) + refillQuantity;
              });
            }
          }
        } catch (error) {
          console.error(`Error actualizando el stock local para el producto ${item.stock_id}:`, error);
        }
        continue;
      }

      if (itemType === 'combo' && item.id) {
        try {
          const combo = await db.combos.get(Number(item.id));
          const comboComponents = combo?.combo_items || combo?.items || [];
          for (const component of comboComponents) {
            const stockId = component.stock_id || component.stock?.id;
            if (!stockId) continue;
            const componentQuantity = Number(component.quantity) * quantity;
            await db.stock.where('id').equals(Number(stockId)).modify(product => {
              product.stock = Number(product.stock) - componentQuantity;
            });
          }
        } catch (error) {
          console.error(`Error actualizando el stock local para el combo ${item.id}:`, error);
        }
      }
    }
    //console.log('📦 Stock local actualizado.');
  }

  /**
   * Sincroniza las ventas pendientes de la cola local con el servidor.
   */
  async syncPendingSales(userId) { // Add userId parameter
    if (this.isSyncing) {
      //console.log('⏳ Ya hay una sincronización en curso.');
      return { synced: 0, failed: 0, alreadySyncing: true };
    }

    // Solo obtener ventas pendientes que no hayan excedido el límite de reintentos
    const pendingSales = await db.pending_sales
      .where('synced').equals(0)
      .and(sale => sale.user_id === userId) // Filter by user_id
      .filter(sale => (sale.retryCount || 0) < this.MAX_RETRIES)
      .toArray();

    if (pendingSales.length === 0) {
      return { synced: 0, failed: 0 };
    }

    this.isSyncing = true;

    //console.log(`📤 Sincronizando ${pendingSales.length} venta(s) pendientes...`);

    const syncPromises = pendingSales.map(sale => {
      return (async () => {
        try {
          const { local_id, synced, server_id, retryCount, lastError, ...saleData } = sale;
          const response = await Api.post('/sales', saleData);
          await db.pending_sales.update(local_id, {
            synced: 1,
            server_id: response.data.id,
            lastError: null,
          });
          return { status: 'fulfilled', local_id };
        } catch (error) {
          const newRetryCount = (sale.retryCount || 0) + 1;
          const errorMessage = error.response?.data?.error || error.message;
          if (newRetryCount >= this.MAX_RETRIES) {
            await db.pending_sales.update(sale.local_id, {
              synced: -1,
              lastError: `Fallo permanente: ${errorMessage}`,
              retryCount: newRetryCount,
            });
          } else {
            await db.pending_sales.update(sale.local_id, {
              retryCount: newRetryCount,
              lastError: errorMessage,
            });
          }
          return { status: 'rejected', local_id, error: errorMessage };
        }
      })();
    });

    const results = await Promise.allSettled(syncPromises);
    
    const syncedCount = results.filter(r => r.status === 'fulfilled').length;
    const failedCount = results.filter(r => r.status === 'rejected').length;

    this.isSyncing = false;
    const permanentlyFailedCount = await db.pending_sales.where('synced').equals(-1).count();
    const finalMessage = `${syncedCount} ventas sincronizadas${failedCount > 0 ? `, ${failedCount} fallaron` : ''}${permanentlyFailedCount > 0 ? `, ${permanentlyFailedCount} fallaron permanentemente` : ''}`;

    //console.log(`🏁 Sincronización completada: ${finalMessage}`);

    return { synced: syncedCount, failed: failedCount, permanentlyFailed: permanentlyFailedCount };
  }

  /**
   * Sincroniza las ventas pendientes con un ID de sesión de caja real.
   * @param {number} realCashSessionId - El ID de la sesión de caja creada en el servidor.
   * @param {function} onProgress - Callback para notificar el progreso (ej. onProgress({ current, total })).
   */
  async syncPendingSalesWithSession(realCashSessionId, userId, onProgress) { // Add userId parameter
    //console.log(`[SyncService] 🚀 Iniciando sincronización de ventas pendientes con sesión de caja real: ${realCashSessionId}`);

    // Solo obtener ventas pendientes que no hayan excedido el límite de reintentos
    const pendingSales = await db.pending_sales
      .where('synced').equals(0)
      .and(sale => sale.user_id === userId) // Filter by user_id
      .filter(sale => (sale.retryCount || 0) < this.MAX_RETRIES)
      .toArray();

    const total = pendingSales.length;

    if (total === 0) {
      return { synced: 0, failed: 0 };
    }

    const syncPromises = pendingSales.map((sale, i) => {
      onProgress({ current: i + 1, total });
      return (async () => {
        try {
          const { local_id, synced, server_id, retryCount, lastError, ...saleData } = sale;
          saleData.cash_session_id = realCashSessionId;
          const response = await Api.post('/sales', saleData);
          await db.pending_sales.update(local_id, {
            synced: 1,
            server_id: response.data.id,
            lastError: null,
          });
          return { status: 'fulfilled', local_id };
        } catch (error) {
          const newRetryCount = (sale.retryCount || 0) + 1;
          const errorMessage = error.response?.data?.error || error.message;
          if (newRetryCount >= this.MAX_RETRIES) {
            await db.pending_sales.update(sale.local_id, {
              synced: -1,
              lastError: `Fallo permanente: ${errorMessage}`,
              retryCount: newRetryCount,
            });
          } else {
            await db.pending_sales.update(sale.local_id, {
              retryCount: newRetryCount,
              lastError: errorMessage,
            });
          }
          return { status: 'rejected', local_id, error: errorMessage };
        }
      })();
    });

    const results = await Promise.allSettled(syncPromises);

    const syncedCount = results.filter(r => r.status === 'fulfilled').length;
    const failedCount = results.filter(r => r.status === 'rejected').length;

    const permanentlyFailedCount = await db.pending_sales.where('synced').equals(-1).count();

    await this.clearPendingSales(userId); // Limpiar ventas ya sincronizadas

    return { synced: syncedCount, failed: failedCount, permanentlyFailed: permanentlyFailedCount };
  }

  async syncPendingCashMovements(userId, onProgress) {
    if (this.isSyncing) {
      console.warn('[SyncService] Sync already in progress, skipping cash movements sync.');
      return { synced: 0, failed: 0, alreadySyncing: true };
    }

    try {
      this.isSyncing = true;
      const pendingMovements = await db.pending_cash_movements
        .where('synced').equals(0)
        .and(mov => mov.user_id === userId)
        .filter(mov => (mov.retryCount || 0) < this.MAX_RETRIES)
        .toArray();

      const total = pendingMovements.length;
      if (total === 0) {
        return { synced: 0, failed: 0 };
      }

      const syncPromises = pendingMovements.map((movement, i) => {
        if (onProgress) onProgress({ current: i + 1, total });
        return (async () => {
          try {
            const { local_id, synced, server_id, retryCount, lastError, ...movementData } = movement;
            const response = await Api.post('/cash-sessions/movement', movementData);
            await db.pending_cash_movements.update(local_id, {
              synced: 1,
              server_id: response.data.id,
              lastError: null,
            });
            return { status: 'fulfilled', local_id };
          } catch (error) {
            const newRetryCount = (movement.retryCount || 0) + 1;
            const errorMessage = error.response?.data?.error || error.message;
            if (newRetryCount >= this.MAX_RETRIES) {
              await db.pending_cash_movements.update(movement.local_id, {
                synced: -1,
                lastError: `Fallo permanente: ${errorMessage}`,
                retryCount: newRetryCount,
              });
            } else {
              await db.pending_cash_movements.update(movement.local_id, {
                retryCount: newRetryCount,
                lastError: errorMessage,
              });
            }
            return { status: 'rejected', local_id, error: errorMessage };
          }
        })();
      });

      const results = await Promise.allSettled(syncPromises);

      const syncedCount = results.filter(r => r.status === 'fulfilled').length;
      const failedCount = results.filter(r => r.status === 'rejected').length;

      await this.clearPendingCashMovements(userId);

      return { synced: syncedCount, failed: failedCount };
    } finally {
      this.isSyncing = false;
    }
  }

  async syncPendingTickets(userId, onProgress) {
    if (this.isSyncing) {
      console.warn('[SyncService] Sync already in progress, skipping pending tickets sync.');
      return { synced: 0, failed: 0, alreadySyncing: true };
    }

    try {
      this.isSyncing = true;
      const ticketsToSync = await db.pending_tickets
        .where('sync_status').notEqual('synced')
        .toArray();

      const total = ticketsToSync.length;
      if (total === 0) {
        return { synced: 0, failed: 0 };
      }

      const syncPromises = ticketsToSync.map((ticket, i) => {
        if (onProgress) onProgress({ current: i + 1, total });
        return (async () => {
          try {
            switch (ticket.sync_status) {
              case 'created':
                const createResponse = await Api.post('/pending-tickets', ticket.data);
                await db.pending_tickets.update(ticket.local_id, {
                  server_id: createResponse.data.ticket.id,
                  sync_status: 'synced'
                });
                break;
              case 'updated':
                await Api.put(`/pending-tickets/${ticket.server_id}`, ticket.data);
                await db.pending_tickets.update(ticket.local_id, { sync_status: 'synced' });
                break;
              case 'deleted':
                await Api.delete(`/pending-tickets/${ticket.server_id}`);
                await db.pending_tickets.delete(ticket.local_id);
                break;
            }
            return { status: 'fulfilled', local_id: ticket.local_id };
          } catch (error) {
            console.error(`❌ Error sincronizando ticket local ${ticket.local_id}.`, error);
            return { status: 'rejected', local_id: ticket.local_id, error };
          }
        })();
      });

      const results = await Promise.allSettled(syncPromises);

      const syncedCount = results.filter(r => r.status === 'fulfilled').length;
      const failedCount = results.filter(r => r.status === 'rejected').length;

      //console.log(`[SyncService] ✅ Sincronización de tickets completada. ${syncedCount} exitosos, ${failedCount} fallidos.`);
      return { synced: syncedCount, failed: failedCount };

    } finally {
      this.isSyncing = false;
    }
  }

  async syncAllPendingTickets() {
    if (this.isSyncing) {
      console.warn('[SyncService] Sync already in progress, skipping full ticket sync-down.');
      return;
    }
    this.isSyncing = true;
    //console.log('[SyncService] 🔄 Executing full sync of pending tickets from server...');
    try {
      const res = await Api.get('/pending-tickets');
      const serverData = res.data || [];
      await syncServerTicketsToLocal(serverData);
    } catch (error) {
      console.error('[SyncService] ❌ Error during full sync of pending tickets:', error);
    } finally {
      this.isSyncing = false;
    }
  }


  async clearPendingCashMovements(userId) {
    try {
      const count = await db.pending_cash_movements.where('synced').anyOf(1, -1).delete();
      //console.log(`🗑️ ${count} movimientos de caja sincronizados o fallidos eliminados de la cola local.`);
      return { success: true, count };
    } catch (error) {
      console.error('❌ Error al limpiar movimientos de caja pendientes:', error);
      return { success: false, error };
    }
  }

  /**
   * Obtiene estadísticas de la cola de sincronización.
   */
  async getSyncStats(userId) {
    const pendingSalesCount = await db.pending_sales
      .where('synced').equals(0)
      .and(sale => sale.user_id === userId) // Filter by user_id
      .filter(sale => (sale.retryCount || 0) < this.MAX_RETRIES)
      .count();

    const permanentlyFailedSalesCount = await db.pending_sales
      .where('synced').equals(-1)
      .and(sale => sale.user_id === userId) // Filter by user_id
      .count();

    // Add pending tickets count
    const pendingTicketsCount = await db.pending_tickets
      .where('sync_status').notEqual('synced')
      .and(ticket => ticket.data.user_id === userId)
      .count();

    const pendingCashMovementsCount = await db.pending_cash_movements
      .where('synced').equals(0)
      .and(movement => movement.user_id === userId)
      .count();

    const pendingSessionsCount = await db.local_cash_sessions
      .where({ status: 'pending_sync', user_id: userId })
      .count();

    //console.log(`[SyncService] 📊 Ventas pendientes detectadas para el usuario ${userId}: ${pendingSalesCount}, Tickets pendientes: ${pendingTicketsCount}, Movimientos de caja pendientes: ${pendingCashMovementsCount}, Sesiones pendientes: ${pendingSessionsCount}, Fallidas permanentemente: ${permanentlyFailedSalesCount}`);
    return {
      pendingSales: pendingSalesCount,
      pendingTickets: pendingTicketsCount,
      pendingCashMovements: pendingCashMovementsCount,
      pendingSessions: pendingSessionsCount, // <-- AÑADIDO
      permanentlyFailedSales: permanentlyFailedSalesCount
    };
  }



  /**
   * Elimina todas las ventas pendientes (synced: 0) de la cola local.
   * Útil para limpiar registros que no se pudieron sincronizar.
   */
  async clearPendingSales() {
    try {
      // Eliminar ventas que están sincronizadas (1) o fallaron permanentemente (-1)
      const count = await db.pending_sales.where('synced').anyOf(1, -1).delete();
      //console.log(`🗑️ ${count} ventas sincronizadas o fallidas permanentemente eliminadas de la cola local.`);

      return { success: true, count };
    } catch (error) {
      console.error('❌ Error al limpiar ventas pendientes:', error);

      return { success: false, error };
    }
  }

  async createLocalCashSession(openingAmount, userId) {
    if (!userId) {
      throw new Error('Se requiere un ID de usuario para crear una sesión de caja local.');
    }

    const tempId = crypto.randomUUID();
    const newLocalSession = {
      id: tempId,
      isLocal: true,
      user_id: userId,
      opening_amount: parseFloat(openingAmount),
      opened_at: new Date().toISOString(),
      status: 'pending_sync',
      // Otros campos que puedan ser necesarios para la UI, como `current_cash`
      current_cash: parseFloat(openingAmount)
    };

    try {
      await db.transaction('rw', db.local_cash_sessions, db.active_cash_session, async () => {
        // Guardar en la tabla de sesiones locales pendientes
        await db.local_cash_sessions.add(newLocalSession);
        // Limpiar la sesión activa anterior y establecer la nueva
        await db.active_cash_session.clear();
        await db.active_cash_session.put(newLocalSession);
      });

      //console.log(`[SyncService] 📦 Creada sesión de caja local con ID temporal: ${tempId}`);
      return { success: true, session: newLocalSession };
    } catch (error) {
      console.error('❌ Error al crear la sesión de caja local:', error);
      throw new Error('No se pudo crear la sesión de caja en el dispositivo.');
    }
  }

  async syncPendingCashSession(userId) {
    if (!userId) throw new Error('User ID is required to sync a pending session.');

    const localSession = await db.local_cash_sessions.where({ user_id: userId, status: 'pending_sync' }).first();

    if (!localSession) {
      //console.log('[SyncService] No hay sesiones de caja locales pendientes para sincronizar.');
      return { success: true, message: 'No pending session found.' };
    }

    //console.log(`[SyncService] 🚀 Encontrada sesión local pendiente: ${localSession.id}. Sincronizando...`);

    try {
      const response = await Api.post('/cash-sessions/open', {
        user_id: localSession.user_id,
        opening_amount: localSession.opening_amount,
        opened_at: localSession.opened_at // Enviar la fecha de apertura original
      });

      const realSession = response.data.session;
      //console.log(`[SyncService] ✅ Sesión real creada en el servidor con ID: ${realSession.id}`);

      // Actualizar todas las tablas locales en una transacción
      await db.transaction('rw', db.local_cash_sessions, db.active_cash_session, db.pending_sales, db.pending_cash_movements, db.pending_tickets, async () => {
        // 1. Actualizar ventas pendientes
        const salesToUpdate = await db.pending_sales.where({ cash_session_id: localSession.id }).toArray();
        if (salesToUpdate.length > 0) {
          const saleUpdates = salesToUpdate.map(sale => db.pending_sales.update(sale.local_id, { cash_session_id: realSession.id }));
          await Promise.all(saleUpdates);
          //console.log(`[SyncService] 🔄 Actualizadas ${salesToUpdate.length} ventas pendientes con el nuevo ID de sesión.`);
        }

        // 2. Actualizar movimientos pendientes
        const movementsToUpdate = await db.pending_cash_movements.where({ cash_session_id: localSession.id }).toArray();
        if (movementsToUpdate.length > 0) {
          const movementUpdates = movementsToUpdate.map(move => db.pending_cash_movements.update(move.local_id, { cash_session_id: realSession.id }));
          await Promise.all(movementUpdates);
          //console.log(`[SyncService] 🔄 Actualizados ${movementsToUpdate.length} movimientos pendientes con el nuevo ID de sesión.`);
        }

        // 3. Actualizar tickets pendientes
        const ticketsToUpdate = await db.pending_tickets.filter(ticket => ticket.data.cash_session_id === localSession.id).toArray();
        if (ticketsToUpdate.length > 0) {
          const ticketUpdates = ticketsToUpdate.map(ticket =>
            db.pending_tickets.update(ticket.local_id, { 'data.cash_session_id': realSession.id })
          );
          await Promise.all(ticketUpdates);
          //console.log(`[SyncService] 🔄 Actualizados ${ticketsToUpdate.length} tickets pendientes con el nuevo ID de sesión.`);
        }

        // 4. Reemplazar la sesión activa
        await db.active_cash_session.clear();
        await db.active_cash_session.put(realSession);
        //console.log('[SyncService] 🔄 Sesión activa actualizada con la sesión del servidor.');

        // 5. Eliminar la sesión local pendiente
        await db.local_cash_sessions.delete(localSession.id);
        //console.log(`[SyncService] 🗑️ Eliminada sesión local pendiente: ${localSession.id}`);
      });

      if (this.queryClient) {
        //console.log(`[SyncService] Refrescando caché para la sesión activa del usuario ${userId}`);
        await this.queryClient.refetchQueries(['activeCashSession', userId]);
        await this.queryClient.invalidateQueries(['cash-sessions', userId]); // Invalidate general cash sessions query too
      }

      return { success: true, session: realSession };

    } catch (error) {
      console.error('❌ Error al sincronizar la sesión de caja pendiente:', error);
      throw new Error('No se pudo sincronizar la sesión de caja con el servidor.');
    }
  }
}
export const syncService = new SyncService();
