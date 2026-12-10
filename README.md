# WorksDesk

Works and bill monitoring for the division office. Static site on GitHub Pages, with Supabase for login and the shared database.

## What can be edited on the site
Works, scheme agreements (with RA bills) and in-process bills can be added, edited and deleted by any signed-in user. Each change records who made it and when (shown in the edit window).

## Files
- `index.html`, `styles.css`, `app.js`: the site
- `supabase-config.js`: project URL and publishable (anon) key. Never put a service_role key here.
- `data.js`: imported workbook data, used only as a read-only fallback while the database is empty. Delete it once the data is in Supabase, because anyone can download it.

## Supabase
Tables, access policies and the imported data are set up by an SQL script run in the Supabase SQL Editor. Keep that script out of this repository: it contains the imported financial records.
Create office accounts under Authentication > Users and turn off public sign-ups.
