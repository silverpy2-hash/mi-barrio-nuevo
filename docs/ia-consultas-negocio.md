# Business queries in Mi Barrio IA

The mobile TPV and its extension side panel accept these manual text/voice queries:

- `¿Cuánto vendimos hoy?` / `ventas de hoy`: delivered orders only, by the order's commercial day. Shows paid and unpaid amounts of those same sales separately.
- `¿Cómo está la caja?`: collections by recorded payment date and payment method, recorded refunds, and unpaid orders from the current commercial day. This is not a physical cash count or balance: opening funds and expenses are not included.
- `¿Qué falta entregar?`: new, preparation and in-transit orders across all open days, regardless of payment.
- `¿Qué pedidos siguen sin cobrar?`: unpaid noncancelled, nonarchived orders, including delivered orders, across all open days.
- After sales/cash: `¿Y de eso cuánto fue efectivo?` (also transferencia/POS). The immediately preceding sales/cash scope is retained. Clearing the assistant or submitting another instruction resets it; a changed commercial day requires a new query.

The assistant reuses `MBComercial.day`, `view` and `report`, the configured `config/comercial.corte` and `America/Asuncion`. Historical closed records come from `comercial_pedidos`; live orders override unclosed snapshots. Old archived orders without a certified snapshot are excluded with an explicit warning, as in the commercial panel.

Queries require the administrator. Data is read from the server only, on demand; these queries do not call the language model, write Firestore, close cash registers or change payments/orders. Failed reads or missing cutoff configuration produce an error, not guessed or cached totals. Reads are sequential pages of 200, at most ten pages per collection; larger histories refuse a partial answer. A query can therefore incur up to 4,001 document reads (two collections plus configuration). Concurrent changes during pagination are not an atomic snapshot; use the existing closure flow for final reconciliation.

Only the current business day is supported. This is a bounded conversational query feature, not unrestricted natural-language business automation. Imported WhatsApp customer text and images do not activate business queries. Existing order interpretation and management commands retain their previous flow.

Offline checks: `node --test tests/mi-barrio-ia-negocio.test.mjs`.
