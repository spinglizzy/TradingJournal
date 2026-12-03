import { api } from './client.js'

export const valuationsApi = {
  list:    ()         => api.get('/valuations'),
  get:     (id)       => api.get(`/valuations/${id}`),
  create:  (body)     => api.post('/valuations', body),          // { ticker, name? }
  update:  (id, body) => api.put(`/valuations/${id}`, body),     // { inputs?, name?, status?, conviction?, next_earnings_date? }
  remove:  (id)       => api.delete(`/valuations/${id}`),
  reorder: (ids)      => api.put('/valuations/order', { ids }),
  snapshots:      (id)            => api.get(`/valuations/${id}/snapshots`),
  saveSnapshot:   (id, body)      => api.post(`/valuations/${id}/snapshots`, body),   // { type, note }
  sec:      (id) => api.get(`/valuations/${id}/sec`),
  secFetch: (id) => api.post(`/valuations/${id}/sec/fetch`),   // pulls 10-K/10-Q figures into the shared cache
  secCheck: (id) => api.post(`/valuations/${id}/sec/check`),   // newest filing only, sets has_new_filing
  deleteSnapshot: (id, sid)       => api.delete(`/valuations/${id}/snapshots/${sid}`),
}
