---
published: false   # GitHub Pages: don't publish this README as a web page
---
# trailmap.nz shop

Sells printed maps made in Trail Map Studio (`../trail-maps`). A Next.js site; GitHub Pages can't run it, and doesn't allow shops.

## Add a map or a region

1. In the Studio, set the map up on the Print tab (title, A1, fixed scale), then **Project > Save project file**.
2. `npm run add-map -- ~/Downloads/my-map.tmap.json "Wānaka" "One line about it"`. A new region name makes a new page, `/wanaka`. Adding a map with the same title replaces the old one; to drop a map, delete its file in `content/regions/`. Then list the towns, tracks and peaks on it under `shop.places` in that file: people search for a map by them.
3. `npm run maps` renders the pictures the page needs. It also updates `content/drawn.json`, which puts each picture's fingerprint in its address so nobody is shown an old one.
4. `node tools/render.cjs master <config> <out.pdf>` renders the 300 dpi print file (`PAPER=A0` or `A2` for those, `LOOK=illustrated-summer` for another look). It runs edge to edge with 3 mm of bleed on every side, so an A1 file is 600 × 847 mm and trims to A1. Keep these out of git: the repository is public.

Every shop map is drawn clean, whatever its saved settings say: the map, its trails, a small "ADVENTURE TRAILS" title in Barlow Condensed, a small key to the line colours and small see-through credits, with no panels, legend box, scale or north arrow. The title in the Studio only names the map in the shop. This is `CLEAN` in `tools/render.cjs`. The colours, side-by-side lines, white roads and "4WD access" wording come from `trail-maps/js/trail-lines.js`, which every map shares. Trails packed too tightly to tell apart, like a bike park on a small-scale map, are drawn as single fine lines (`crowdedTrails` there). Which tracks count as 4WD is `fourwd()` in `trail-maps/js/sources.js`: every OpenStreetMap vehicle track that isn't a ski run, or tagged private, closed or for bikes and walkers. Tracks shown to be public are solid pink. The rest are dotted: most carry no access tag at all, so the key says to check access first.

Each region page offers its first six maps by `order`.

**No photo joins:** frame a new map so all its land, plus the 5 cm round the edge, is inside one LINZ aerial survey. Name that survey in `imagery.base` and set `imagery.fillGaps` to false, with `sea.natural` on at the coast. Where that can't be done, use `imagery.base: "blend"` as Tongariro does; it also sets `imagery.fill`, which puts EOX in the credit. Check a blend at 300 dpi, not on the shop pictures: where no two sharp surveys overlap, it falls back to the coarse satellite picture and prints blurry. One survey can still hold straight edges between flights, so look over the whole print file with the contrast turned up before calling it clean. If you find one, try another year's survey or move the frame.

## Styles and seasons

A saved map is one place, drawn in several looks: a style (Satellite, Illustrated) and a season (Summer, Winter). The saved map itself is satellite in summer. Every other look is a small file in `content/looks/`, such as `illustrated-summer.json`, laid over any map when it is drawn. The names are in `lib/looks.ts`.

`outline` in a look is the colour round the trails, whichever reads best: white on summer satellite (what you get if a look doesn't say), black on Illustrated and on winter satellite, where white disappears into the snow. `OUTLINE=white node tools/render.cjs ...` tries another.

Each map lists its looks under `shop.looks`, each `draft` until Josh has checked that look of that map at full print detail and said yes; only then change it to `live`. A live Stripe key refuses drafts, and any size whose price in `content/prices.json` isn't `confirmed`. The page asks for a season only where a map has more than one. Print files in `PRINT_FILES` are named the same way as the pictures: `queenstown-trails-illustrated-A1`.

A map that is renamed or merged into another goes under `moved` in its `region.json`, so old links and unfinished orders still find it.

The home page's example maps, under the flyover, are listed in `content/home.json` as `region/map` or `region/map/style`. They and the regions are laid out by `lib/collage.ts`: rows of one height that fill the width, nothing cropped, with the regions reordered so the rows come out even.

## Sizes and materials

What's sold is in three places: `lib/products.ts` (sizes, materials and their wording), `content/prices.json` (leave a material out of a size and it shows as not made in that size) and `MADE` in `lib/pictures.ts` (how thick each one is). Prices marked `"confirmed": false` are placeholders.

`app/picker/` is the size and material step. It takes a map and prices and says what was chosen, so the map builder can use it as well. The previews are drawn in the visitor's browser by `lib/pictures.ts`, from:

- `public/rooms/`: the room photos.
- `public/maps/<region>/<map>-sheet.webp` and `-corner.webp`: the map with 5 cm extra all round.
- `public/materials/`: each material's corner with no map on it, rendered in Blender by `tools/materials/scene.py` and packed by `encode.py` (both say how to run them).

Canvas sides show the map carrying on past its edge, because mirroring the edge would show the title backwards. So a canvas print file needs 40 mm extra on every side: `SIDES=1 node tools/render.cjs master ...`. The paper weight, 32 mm canvas depth and laminate come from NZ printers' websites. The frame's 20 × 30 mm is a guess. Check them all against the printer that's chosen.

## The map builder

`/design` lets people design their own map, see it on a wall and buy it. It stands on its own for now: only `/request` and a search that finds no map link to it.

- `app/design/` is the page. `workbench.tsx` lays out the steps, `public/map/builder.js` runs them, and `designer.tsx` hands the finished map to `app/picker/` with pictures drawn in the visitor's browser.
- The map drawing is Trail Map Studio's own code, so the preview matches the print. `tools/copy-map-code.mjs` copies it from `../trail-maps/js` into `public/map` before every dev, build and test; the copy isn't in git. `js/design.js` there checks a design and lays out the sheet.
- MapLibre is held at 4.7.1 because prints are drawn with that version. `npm audit` flags it for a hole in its popups and credits box; the builder uses neither, so keep it that way.
- The map turns to any angle but stays flat (Josh wants 2D). `turn` in a design is which way is up, in degrees clockwise from north; when it isn't north, a very small compass joins the key.
- Styles are the shop's two plus Blank, light or dark (`TONES` in `design.js`): the trails on plain paper, in their usual colours.
- Trail outlines are white on dark maps and black on pale ones (`autoOutline` in `design.js`), whichever reads best (Josh, 2026-12-26). The Outline switch in the Trails step overrides it.
- One large marker can be placed. No customer routes or GPX: Josh had them taken out (2026-12-25).
- Wording: plain labels that say what a thing does. No jokes or chat (Josh).
- No Season step: the winter imagery only covers Milford to Wānaka, and isn't online.
- Links: `?region=wanaka` opens on a place, `#d=...` holds a whole shared design, `?order=...` opens a paid order's design.
- The design is kept in pieces in the order's Stripe metadata (`lib/custom.ts`). The order email has it attached with the command that makes the print file.
- To sell them for real: set `LINZ_KEY` to our own permanent LINZ Basemaps key, then change `STATUS` in `lib/custom.ts` to `live`. Until both, a live Stripe key refuses them.

## Frame a map

`/frames` is Josh's page for framing the ready-made maps. Pick a map, then drag, resize and turn its print frame over the live map. Nothing links to it, and it can't change the shop: "Copy framings" gives a few lines of text to paste into the project chat. To use them:

1. `node tools/set-frames.mjs framings.txt` puts them into the saved maps, and has photos blended in where a frame runs past its survey.
2. `npm run maps` redraws the shop's pictures, and `render.cjs master` the print files.
3. Look over each print by eye. The page can only see where a survey stops, not faint lines between flights inside one.

`print.turn` in a saved map is which way is up, in degrees clockwise from north. When it isn't north, a very small compass joins the key. Trail Map Studio's own window still shows the sheet unturned; its export is right.

## The rooms

`lib/rooms.ts` says where the camera stood in each photo and what the scale was measured from. Maps are drawn at true size, give or take about 5%, with the room's own light falling on them. To add a room, put the photo in `tools/rooms/`, its measurements in `lib/rooms.ts`, and run `npm run maps`. The photos are under the free [Unsplash License](https://unsplash.com/license) (commercial use, no credit needed; not Unsplash+):

- Living room: [Raphael](https://unsplash.com/photos/5h_LuBDilto), with the painting taken off the wall.
- Sunny corner: [Julia](https://unsplash.com/photos/aX1TTOuq83M).
- Fireplace: [Cole Ankney](https://unsplash.com/photos/cfUbiZFaIqQ), with most of the mantel cleared, the wall extended upwards and [Clay Banks's boots](https://unsplash.com/photos/BSL837tTPAw) added.
- Hallway: [Clay Banks](https://unsplash.com/photos/ka3Gq_CYz-0), with two prints taken off the wall.
- Front hall: [Clay Banks](https://unsplash.com/photos/wKrfpXTN07Q).

## An order

Buy > Stripe Checkout (NZ addresses only) > `/api/stripe-webhook` > an email to `SHOP_EMAIL` with the print file and address. With `PRINTER=gelato` it is also placed with Gelato as a draft to approve there. The payment in Stripe is marked once that has worked; until then Stripe keeps retrying, so an order can't get lost quietly. Links ending `?from=cafe-name` are recorded on the order and on custom requests.

## Home page video

`public/hero/` holds the flyover: `wide` for computers, `tall` for screens up to 700 px, each as H.264 plus a still of the first frame. It is made in `trail-maps/hero-video/` (branch `claude/project-thread-0mxwxb`). To swap it, replace the files under the same names and raise the number in `app/hero-video.tsx`; set `ROOM_AT` there to the second the pale room appears, when the menu's words turn from white to green; the credits the flyover and the maps need are in `app/credits/page.tsx`, with a short line under every map from `app/credit.tsx`. The room it ends in is a photo by [Raphael (Ajani Kamali Akio)](https://unsplash.com/photos/5h_LuBDilto) (Unsplash License). People who ask for less motion or less data get the still and a play button.

## Going live

Everything goes in accounts belonging to Ideatious.

1. **Vercel** (Pro: the free plan is for non-commercial use only). Merge this folder to `main`, then Add New > Project > import `JoshAtIdeatious/website`. Root Directory `shop`, Framework Next.js, leave the build settings alone. Leave "Include files outside the root directory in the Build Step" on (it is by default) and turn "Skip deployment" off, so changes in `../trail-maps` can be used and rebuilt.
2. **Resend** for email. Add trailmap.nz as a sending domain and put the DNS records it lists where the domain is managed. Make an API key.
3. **Environment variables** in Vercel, as listed in `.env.example`. Start with Stripe test keys, `SITE_URL` as the address Vercel gives the site, and `PUBLIC` empty.
4. **Stripe**: Developers > API keys for `STRIPE_SECRET_KEY`. Then add a webhook to `<site>/api/stripe-webhook` for `checkout.session.completed` and `checkout.session.async_payment_succeeded`; its signing secret is `STRIPE_WEBHOOK_SECRET`. Redeploy after changing any variable. Test and live mode each have their own key, webhook and secret.
5. Buy a map with Stripe's test card, then swap in the live keys, set `SITE_URL=https://trailmap.nz`, move the domain across and set `PUBLIC=1` to let search engines in.

Searches that find no map are kept (the words and the date, nothing about who) and listed at `/searches`, most wanted first. That needs a private Vercel Blob store connected to the project and `SEARCHES_PASSWORD`; the code is `lib/searches.ts`.

Ask LINZ for a permanent Basemaps key before rendering prints for sale, and set it as `LINZ_KEY` for the map builder.

`npm test` runs the order flow against stand-ins for Stripe, Resend and Gelato.
