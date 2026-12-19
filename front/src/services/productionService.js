import { Api } from '../api/api.js';

export const produceStock = async (stockId, quantity) => {
    const { data } = await Api.post(`/stock/${stockId}/produce`, { quantity });
    return data;
};
