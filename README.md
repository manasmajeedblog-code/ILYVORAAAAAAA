# Ilyvora Travels — Sky Scrapper backend proxy

This tiny Node.js/Express server is the missing piece between your
`ilyvora-travels-standalone.html` website and the **Sky Scrapper** flight
API on RapidAPI.

## Why you need this

- RapidAPI keys must stay secret. If the website's JavaScript called
  Sky Scrapper directly, your `X-RapidAPI-Key` would be visible to anyone
  who opens the browser's dev tools — and RapidAPI also blocks direct
  browser (CORS) requests for this API.
- This server holds the key, calls Sky Scrapper on the website's behalf,
  and returns only the flight data the site's UI needs.

## Files in this folder

| File            | Purpose                                                        |
|------------------|-----------------------------------------------------------------|
| `server.js`      | The Express app — the whole proxy logic lives here.             |
| `package.json`   | Dependencies (`express`, `cors`, `dotenv`) and start scripts.    |
| `.env.example`   | Template for your secret key + config. Copy to `.env`.           |

## Setup (one-time)

1. Install [Node.js 18+](https://nodejs.org) if you don't have it.
2. Open a terminal in this `server` folder and run:
   ```
   npm install
   ```
3. Copy `.env.example` to a new file named `.env` in the same folder, and
   paste your real Sky Scrapper key from RapidAPI:
   ```
   RAPIDAPI_KEY=your_real_key_here
   RAPIDAPI_HOST=sky-scrapper.p.rapidapi.com
   ALLOWED_ORIGIN=*
   PORT=8787
   ```
4. Start the server:
   ```
   npm start
   ```
   You should see:
   ```
   [ilyvora-proxy] Sky Scrapper proxy listening on http://localhost:8787
   ```

## Connecting it to the website

Open `ilyvora-travels-standalone.html` and find this near the top of the
`<script>` block:

```js
const API_BASE_URL = window.ILYVORA_API_BASE_URL || 'http://localhost:8787';
```

- **Local testing:** leave it as-is — as long as this server is running
  on your machine on port 8787, the website (opened from the same
  machine) will reach it.
- **Going live:** deploy this `server` folder to any Node.js host (e.g.
  Render, Railway, Fly.io, a VPS, or your own hosting's Node app support),
  set the real environment variables there, and then either:
  - edit the `API_BASE_URL` line above to your deployed URL, e.g.
    `https://api.ilyvoratravels.com`, **or**
  - add this one line in the HTML file's `<head>`, before the closing
    `</script>` tag of the main script, so you don't have to touch the
    rest of the code:
    ```html
    <script>window.ILYVORA_API_BASE_URL = 'https://api.ilyvoratravels.com';</script>
    ```
  Also update `ALLOWED_ORIGIN` in the server's `.env` to your real website
  domain instead of `*` once you deploy, for security.

## What the two endpoints do

- `GET /api/airports?query=Karachi` → live airport/city suggestions used
  by the search form's autocomplete (calls Sky Scrapper's
  `searchAirport`).
- `GET /api/flights/search?...` → live itineraries for a route/date/pax
  combination (calls Sky Scrapper's `searchFlights`, automatically polling
  `searchIncomplete` if Sky Scrapper streams partial results first).

Both endpoints do input validation and return a clear `{ error: "..." }`
JSON body with an appropriate HTTP status if anything goes wrong, which
the website's "Try Again" screen is built to read directly.

## Notes on the Sky Scrapper API itself

- Origin/destination must be resolved through `searchAirport` first —
  Sky Scrapper's own `skyId`/`entityId` values are required by
  `searchFlights`, not raw IATA codes. The website's autocomplete already
  does this for you; a typed-but-unselected airport is rejected by the
  form's validation before any request is sent.
- The free/BASIC RapidAPI tier has a request-per-month quota; the
  10-minute airport-suggestion cache in `server.js` reduces repeated
  calls while a user is typing.
- Sky Scrapper's public tier returns pricing and, when available, a
  `deepLink` back to the original booking source — it does not itself
  take payment or issue tickets. The "Book Now" button opens that link
  when present; otherwise it lets the visitor know your team will confirm
  the fare directly (matching the rest of the site's "real humans, not a
  chatbot" positioning).
