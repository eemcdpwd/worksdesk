# WorksDesk — Works & Bill Monitoring prototype

A colourful, responsive browser application created from the two uploaded workbooks.

## Imported source data

- `BILL STATUS as on 30.10.26.xlsx`: 73 work records across the two source sheets/divisions.
- `DEVINE.xlsx`: 3 scheme agreement records (2 PM-DevINE agreements and 1 CSR agreement), including available RA bill, mobilisation advance, paid, pending and status fields.
- Original source terminology and values are retained. Blank values remain blank. The website does not infer in-process bills from the regular bill register; users add those to the separate In-Process Bills section.

## Run locally

Open `index.html` in a modern browser. For best results, serve this folder with a local static server (for example `python -m http.server 8000`) and open `http://localhost:8000`.

## Current prototype behaviour

- Dashboard totals and division-wise summaries.
- Regular works register with search across work name, contractor, amount, division and bill type; filters by division and bill type.
- Separate scheme-wise agreement cards with RA bill and mobilisation advance details.
- In-process bill form, status tracking, search and removal.
- In-process bill entries are saved in the current browser's `localStorage` only.

## Important: multi-user hosting is not enabled yet

GitHub Pages can host the static website, but it does not provide a shared database, employee login or secure multi-user writes. In this prototype, in-process bill entries are stored only in the browser/device that created them. They will not automatically appear on another employee's device.

To deploy for multiple employees, configure an approved backend such as Supabase (or an organisation-approved database), enable authentication, and apply row-level security policies. Do not put confidential government, employee, pension, bank or financial records into a public database. Obtain departmental approval and security review before using real operational data online.

A starter SQL schema is supplied in `supabase-schema.sql`; it is not a complete production security configuration and must be reviewed and adapted before use. Do not publish a service-role key in the website. Only a restricted anon/public key may be used client-side, with correct authentication and RLS policies.

## Files

- `index.html` — app structure
- `styles.css` — responsive colourful styling
- `app.js` — dashboard, search, filters and local bill-entry storage
- `data.js` — imported workbook data
- `supabase-schema.sql` — starter database tables

## Login screen added
- Supabase email/password sign-in, persistent sessions, sign-out and password reset UI.
- Configure `supabase-config.js` with the Supabase Project URL and publishable/anon key.
- Create employee accounts from Supabase Authentication; keep public sign-ups disabled unless required.
- Bill entries are still stored in browser localStorage and are not shared across users yet.
- Configure reviewed RLS policies and role permissions before production. Never expose a service_role key in browser code.


## Current build
Login has been omitted as requested. Footer credit: Developed by Shuvam Sarkar, Divisional Accountant. This prototype stores in-process entries in the current browser only; it is not yet a shared multi-user database.
