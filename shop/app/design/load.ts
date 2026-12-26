// The map pages' scripts run as they are, not through the shop's bundler: the prints are drawn with the very same files.
const script = (src: string) => new Promise<void>((done, failed) => {
  const s = Object.assign(document.createElement('script'), { src, onload: () => done(), onerror: () => failed(new Error(src)) })
  document.head.append(s)
})
let libraries: Promise<unknown> | undefined

export async function loadMapScript<T>(linzKey: string, at: string): Promise<T> {
  Object.assign(globalThis, { TM_CONFIG: { linzKey } })
  await (libraries ??= Promise.all([script('/map/vendor/maplibre-gl.js'), script('/map/vendor/pmtiles.js')]).catch(e => { libraries = undefined; throw e }))
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ at)
}
