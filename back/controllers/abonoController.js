import abonoService from '../services/abonoService.js';

const abonoController = {
    async getAbono(req, res) {
        try {
            const data = await abonoService.getAbono();
            res.json(data);
        } catch (error) {
            console.error('Error al obtener la información del abono:', error);
            res.status(500).json({ error: 'Error al obtener la información del abono.' });
        }
    },

    async updateConfig(req, res) {
        try {
            const config = await abonoService.updateConfig(req.body);
            res.json({ message: 'Configuración del abono actualizada.', config });
        } catch (error) {
            console.error('Error al actualizar la configuración del abono:', error);
            res.status(500).json({ error: 'Error al actualizar la configuración del abono.' });
        }
    },

    async createPago(req, res) {
        try {
            const pago = await abonoService.createPago(req.body);
            res.status(201).json({ message: 'Período creado correctamente.', pago });
        } catch (error) {
            console.error('Error al crear el período de abono:', error);
            res.status(400).json({ error: error.message || 'Error al crear el período de abono.' });
        }
    },

    async updatePago(req, res) {
        try {
            const pago = await abonoService.updatePago(
                req.params.id,
                req.body,
                req.session?.usuario?.id
            );
            res.json({ message: 'Registro de abono actualizado.', pago });
        } catch (error) {
            console.error('Error al actualizar el registro de abono:', error);
            res.status(400).json({ error: error.message || 'Error al actualizar el registro de abono.' });
        }
    }
};

export default abonoController;
