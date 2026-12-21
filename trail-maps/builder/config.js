// Settings for the map builder. The shop replaces this file with its own values.
globalThis.TM_CONFIG = {
  linzKey: '',                            // LINZ Basemaps key. Blank = a temporary one per visitor, fine for trying it out only
  dataBase: '',                           // where nz-trails.pmtiles and nz-roads.pmtiles live. Blank = GitHub
  checkoutUrl: '/api/custom-checkout',    // POST { design, size, from } → { url } to pay at, or { error }
  pricesUrl: '/api/prices',               // GET → { currency, sizes: { A1: { cents } } }
  homeUrl: '/',
};
