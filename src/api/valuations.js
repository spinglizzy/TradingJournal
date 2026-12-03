import { api } from './client.js'

export const valuationsApi = {
  enabled: ()         => api.get('/valuations/enabled'),
  list:    ()         => api.get('/valuations'),
  get:     (id)       => api.get(`/valuations/${id}`),
  create:  (body)     => api.post('/valuations', body),          // { ticker, name? }
  update:  (id, body) => api.put(`/valuations/${id}`, body),     // { inputs?, name?, status?, conviction?, next_earnings_date? }
  remove:  (id)       => api.delete(`/valuations/${id}`),
  reorder: (ids)      => api.put('/valuations/order', { ids }),
  snapshots:      (id)            => api.get(`/valuations/${id}/snapshots`),
  saveSnapshot:   (id, body)      => api.post(`/valuations/${id}/snapshots`, body),   // { type, note }
  deleteSnapshot: (id, sid)       => api.delete(`/valuations/${id}/snapshots/${sid}`),
}
