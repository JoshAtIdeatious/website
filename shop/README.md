---
published: false   # GitHub Pages: don't publish this README as a web page
---
# trailmap.nz shop

Sells printed maps made in Trail Map Studio (`../trail-maps`). A Next.js site; GitHub Pages can't run it, and doesn't allow shops.

## Add a map or a region

1. In the Studio, set the map up on the Print tab (title, A1, fixed scale), then **Project > Save project file**.
2. `npm run add-map -- ~/Downloads/my-map.tmap.json "Wānaka" "One line about it"`. A new region name makes a new page, `/wanaka`.
3. `npm run maps` renders the pictures the page shows.
4. `node tools/render.cjs master <config> <out.pdf>` renders the 300 dpi print file (`PAPER=A0` for A0). Keep these out of git: the repository is public.

Each region page shows its first six maps by `order`. A map's `status` is `draft` until you change it to `live` (`existing` marks the three that were already on sale); a live Stripe key refuses drafts, and any size whose price in `content/prices.json` isn't `confirmed`.

## An order

Buy > Stripe Checkout (NZ addresses only) > `/api/stripe-webhook` > an email to `SHOP_EMAIL` with the print file and address. With `PRINTER=gelato` it is also placed with Gelato as a draft to approve there. The payment in Stripe is marked once that has worked; until then Stripe keeps retrying, so an order can't get lost quietly. Links ending `?from=cafe-name` are recorded on the order and on custom requests.

## Going live

Settings are listed in `.env.example`. In Stripe, point a webhook at `/api/stripe-webhook` for `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Ask LINZ for a permanent Basemaps key before rendering prints for sale. Set `PUBLIC=1` to let search engines in.

`npm test` runs the order flow against stand-ins for Stripe, Resend and Gelato.
