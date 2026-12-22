# EcoPark Vision frontend

One Vite project builds two React apps. `src/main.tsx` picks one.

| App | Entry | Shown when |
|---|---|---|
| Parking dashboards (home, driver, admin, attendant, entrance display, library) | `src/parking/Local.tsx` | The page has `data-local` (added by `backend.local`) or `VITE_ECOPARK_DASHBOARDS=1` |
| Operator console (Supabase sign-in) | `src/App.tsx` | Otherwise |

`VITE_ECOPARK_HOSTED=1` also limits the dashboards to what the hosted demo offers.

## Design system

- `src/styles/tokens.css`: colours for both themes, type, radii, shadows and control size. Change colours here only.
- `src/styles/ui.css`: buttons, fields, cards, badges, tables, dialogs, charts.
- `src/styles/shell.css`: top bar, sidebar, page columns, settings layout.
- `src/ui/`: shared components. Use `Button` (blocks repeat clicks while a promise runs), `Dialog`, `toast()` and `ask()`.
- `public/assets/theme.js` sets the theme before the first paint. It is a separate file because the content security policy forbids inline scripts.
- Fonts (Geist and Overpass, both OFL) are bundled, so the app stays usable offline.

## Commands

```
npm run dev       # console with hot reload
npm run lint
npm test          # unit tests
npm run build     # type check and build to dist/
npx playwright test
```

Build before running Playwright. It starts `backend.local` with an empty temporary database for the dashboards and mocks Supabase and the processing server for the console. Set `E2E_PYTHON` to an interpreter with `requirements.txt` installed, and `E2E_CHROME` to use your own Chromium. `e2e/app.spec.ts` needs a real console backend and runs only with `E2E_LIVE=1`.
