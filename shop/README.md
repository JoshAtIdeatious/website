---
published: false   # GitHub Pages: don't publish this README as a web page
---
# trailmap.nz shop

Sells printed maps made in Trail Map Studio (`../trail-maps`). A Next.js site; GitHub Pages can't run it, and doesn't allow shops.

## Add a map or a region

1. In the Studio, set the map up on the Print tab (title, A1, fixed scale), then **Project > Save project file**.
2. `npm run add-map -- ~/Downloads/my-map.tmap.json "Wānaka" "One line about it"`. A new region name makes a new page, `/wanaka`. Adding a map with the same title replaces the old one; to drop a map, delete its file in `content/regions/`.
3. `npm run maps` renders the pictures the page shows, including the map hanging in each room. Visitors can see a replaced picture for a few hours, until the site's image cache catches up.
4. `node tools/render.cjs master <config> <out.pdf>` renders the 300 dpi print file (`PAPER=A0` for A0). It runs edge to edge with 3 mm of bleed on every side, so an A1 file is 600 × 847 mm and trims to A1. Keep these out of git: the repository is public.

Every shop map is drawn clean, whatever its saved settings say: the map, its trails, a small "Adventure Trails" title and small see-through credits, with no legend, scale or north arrow. The title in the Studio only names the map in the shop. This is `CLEAN` in `tools/render.cjs`. The colours, side-by-side lines, white roads and "4WD access" wording come from `trail-maps/js/trail-lines.js`, which every map shares. Which tracks count as 4WD is `fourwd()` in `trail-maps/js/sources.js`: every OpenStreetMap vehicle track that isn't tagged private, closed or for bikes and walkers. Most tracks carry no access tag at all, so a pink line is not proof that the public may drive it.

Each region page shows its first six maps by `order`. A map's `status` is `draft` until you change it to `live` (`existing` marks the three that were already on sale); a live Stripe key refuses drafts, and any size whose price in `content/prices.json` isn't `confirmed`.

The home page's example maps, under the flyover, are listed in `content/home.json` as `region/map`. Two upright maps and a wide one fill the row best.

## The rooms

`tools/rooms.mjs` hangs each map in real photographs (`tools/rooms/`), at close to true size, unframed, with the room's own light falling on it. To add a room, add a photo and its measurements there and its name in `region-shop.tsx`. The photos are under the free [Unsplash License](https://unsplash.com/license) (commercial use, no credit needed; not Unsplash+):

- Living room: [Julia](https://unsplash.com/photos/aX1TTOuq83M).
- Fireplace: [Cole Ankney](https://unsplash.com/photos/cfUbiZFaIqQ), with most of the mantel cleared, the wall extended upwards and [Clay Banks's boots](https://unsplash.com/photos/BSL837tTPAw) added.
- Hallway: [Clay Banks](https://unsplash.com/photos/ka3Gq_CYz-0), with two prints taken off the wall.
- Front hall: [Clay Banks](https://unsplash.com/photos/wKrfpXTN07Q).

## An order

Buy > Stripe Checkout (NZ addresses only) > `/api/stripe-webhook` > an email to `SHOP_EMAIL` with the print file and address. With `PRINTER=gelato` it is also placed with Gelato as a draft to approve there. The payment in Stripe is marked once that has worked; until then Stripe keeps retrying, so an order can't get lost quietly. Links ending `?from=cafe-name` are recorded on the order and on custom requests.

## Home page video

`public/hero/` holds the flyover: `wide` for computers, `tall` for screens up to 700 px, each as H.264 plus a still of the first frame. It is made in `trail-maps/hero-video/` (branch `claude/project-thread-0mxwxb`). To swap it, replace the files under the same names and raise the number in `app/hero-video.tsx`; the imagery credit is in `app/page.tsx`. The room it ends in is a photo by [Raphael (Ajani Kamali Akio)](https://unsplash.com/photos/5h_LuBDilto) (Unsplash License). People who ask for less motion or less data get the still and a play button.

## Going live

Everything goes in accounts belonging to Ideatious.

1. **Vercel** (Pro: the free plan is for non-commercial use only). Merge this folder to `main`, then Add New > Project > import `JoshAtIdeatious/website`. Root Directory `shop`, Framework Next.js, leave the build settings alone. Leave "Include files outside the root directory in the Build Step" on (it is by default) and turn "Skip deployment" off, so changes in `../trail-maps` can be used and rebuilt.
2. **Resend** for email. Add trailmap.nz as a sending domain and put the DNS records it lists where the domain is managed. Make an API key.
3. **Environment variables** in Vercel, as listed in `.env.example`. Start with Stripe test keys, `SITE_URL` as the address Vercel gives the site, and `PUBLIC` empty.
4. **Stripe**: Developers > API keys for `STRIPE_SECRET_KEY`. Then add a webhook to `<site>/api/stripe-webhook` for `checkout.session.completed` and `checkout.session.async_payment_succeeded`; its signing secret is `STRIPE_WEBHOOK_SECRET`. Redeploy after changing any variable. Test and live mode each have their own key, webhook and secret.
5. Buy a map with Stripe's test card, then swap in the live keys, set `SITE_URL=https://trailmap.nz`, move the domain across and set `PUBLIC=1` to let search engines in.

Ask LINZ for a permanent Basemaps key before rendering prints for sale.

`npm test` runs the order flow against stand-ins for Stripe, Resend and Gelato.
