// The builder's page: the sheet on its bench, and the panel of steps. It only sets the page out;
// public/map/builder.js finds everything here by its id and brings it to life.
const Seg = ({ group, options, className = '' }: { group: string; options: [string, string][]; className?: string }) => (
  <div className={`seg ${className}`} data-group={group}>{options.map(([v, name]) => <button key={v} type="button" data-v={v}>{name}</button>)}</div>
)
const Check = ({ path, children }: { path: string; children: React.ReactNode }) => <label><input type="checkbox" data-check={path} /> {children}</label>
const STEPS = [['place', 'Place'], ['look', 'Style'], ['trails', 'Trails'], ['yours', 'Yours'], ['words', 'Words']]
const Step = ({ id, children }: { id: string; children: React.ReactNode }) => <section role="tabpanel" id={`s-${id}`} aria-labelledby={`t-${id}`} hidden={id !== 'place'}>{children}</section>

export function Workbench() {
  return (
    <>
      <section className="bench" id="stage" aria-label="Your map">
        <div className="sheet" id="sheet">
          <div className="sheet__map" id="map" />
          <canvas className="sheet__over" id="over" aria-hidden="true" />
          <div className="sheet__busy" id="busy" role="status"><i />Drawing your map</div>
        </div>
        <div className="hint" id="hint" role="status" hidden><span /><button type="button" id="hint-undo" hidden>Undo</button><button type="button" id="hint-done">Done</button></div>
        <div className="tools">
          <button type="button" id="zoom-in" aria-label="Zoom in">+</button>
          <button type="button" id="zoom-out" aria-label="Zoom out">−</button>
        </div>
        <button type="button" className="closeup" id="closeup" aria-label="See it up close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 21-5.5-5.5M10.5 17.500a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM7.500 10.500h6M10.500 7.500v6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg><span>See it up close</span></button>
        <p className="attrib">Map data © <a href="https://www.linz.govt.nz/products-services/data/licensing-and-using-data/attributing-linz-data" target="_blank" rel="noopener">LINZ CC BY 4.0</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a><span id="attrib-eox" hidden> · <a href="https://cloudless.eox.at" target="_blank" rel="noopener">Sentinel-2 cloudless 2016 by EOX</a></span></p>
        <div className="hanging" id="hanging" role="status" hidden><i />Hanging your map…</div>
      </section>

      <section className="panel" aria-label="Your choices">
        <header className="head">
          <h1>Design your own map</h1>
          <button type="button" className="link" id="restart">Start again</button>
        </header>
        <div className="steps" role="tablist" aria-label="Steps">
          {STEPS.map(([id, name]) => <button key={id} role="tab" type="button" id={`t-${id}`} aria-controls={`s-${id}`} aria-selected={id === 'place'}>{name}</button>)}
        </div>

        <div className="body">
          <Step id="place">
            <h2>Where’s your place?</h2>
            <div className="search">
              <label className="sr" htmlFor="q">Search for a town, peak, hut or trail</label>
              <input id="q" type="search" placeholder="A town, peak, hut or trail" autoComplete="off" role="combobox" aria-expanded="false" aria-controls="results" aria-autocomplete="list" />
              <ul id="results" role="listbox" hidden />
            </div>
            <p className="aside">Then drag and zoom the map until it’s framed how you like it.</p>
            <h3>Or start somewhere good</h3>
            <div className="chips" id="regions" />
          </Step>

          <Step id="look">
            <h2>How should it look?</h2>
            <div className="picks" data-group="look">
              {[['satellite', 'Satellite'], ['illustrated', 'Illustrated']].map(([v, name]) => <button key={v} type="button" data-v={v}><img src={`/map/looks/${v}.jpg`} alt="" />{name}</button>)}
            </div>
            <div id="photo-pick" hidden>
              <h3>Photo taken in</h3>
              <div className="chips" id="photos" />
            </div>
            <h3>Shape</h3>
            <Seg group="shape" options={[['portrait', 'Portrait'], ['landscape', 'Landscape']]} />
          </Step>

          <Step id="trails">
            <h2>Which trails?</h2>
            <Seg group="trails.show" options={[['all', 'All'], ['walk', 'Walking'], ['bike', 'Biking'], ['none', 'None']]} />
            <div id="trail-style">
              <h3>Colour</h3>
              <div className="swatches" data-group="trails.colour" id="trail-colours" />
              <h3>Line</h3>
              <Seg group="trails.weight" options={[['fine', 'Fine'], ['regular', 'Regular'], ['bold', 'Bold']]} />
            </div>
            <h3>Also show</h3>
            <div className="checks">
              <Check path="show.fourwd">4WD access</Check>
              <Check path="trails.names">Trail names</Check>
              <Check path="show.places">Place names</Check>
              <Check path="show.peaks">Peaks</Check>
              <Check path="show.huts">Huts</Check>
              <Check path="show.roads">Roads</Check>
              <Check path="show.contours">Contours <small id="contour-note" hidden>zoom in to use</small></Check>
            </div>
          </Step>

          <Step id="yours">
            <h2>Make it yours</h2>
            <p className="aside">The ride you’re proud of, the hut you got engaged in, the bit where Dave fell in.</p>
            <h3>Routes</h3>
            <ul className="items" id="routes" />
            <div className="pair">
              <label className="btn"><input type="file" id="gpx" accept=".gpx,.kml,.geojson,.json" className="sr" />Upload a GPX</label>
              <button type="button" className="btn" id="draw">Draw it on the map</button>
            </div>
            <p className="aside small">Your own recording, or one you’re allowed to print. GPX, KML and GeoJSON work.</p>
            <h3>Pins</h3>
            <ul className="items" id="pins" />
            <button type="button" className="btn" id="add-pin">Drop a pin</button>
          </Step>

          <Step id="words">
            <h2>Want any words on it?</h2>
            <p className="aside">Small, in the top corner. Empty the boxes and it’s just the map.</p>
            <label className="field">Title <input id="title" type="text" maxLength={40} /></label>
            <label className="field">Line underneath <input id="subtitle" type="text" maxLength={80} /></label>
            <div id="lettering" hidden>
              <h3>Lettering</h3>
              <div className="seg fonts" data-group="font">
                <button type="button" data-v="classic" style={{ fontFamily: 'Libre Caslon Text' }}>Trail</button>
                <button type="button" data-v="bold" style={{ fontFamily: 'Barlow Condensed' }}>TRAIL</button>
                <button type="button" data-v="hand" style={{ fontFamily: 'Caveat' }}>Trail</button>
              </div>
            </div>
            <div className="checks"><Check path="key">Trail key</Check></div>
          </Step>
        </div>

        <footer className="foot">
          <button type="button" className="btn" id="back" hidden>Back</button>
          <button type="button" className="btn primary" id="next">Next: style</button>
        </footer>
      </section>

      <dialog id="close-dlg" aria-labelledby="close-h">
        <header><h2 id="close-h">Up close, about life size on A1</h2><button type="button" className="link" id="close-x">Close</button></header>
        <div className="close-map" id="close-map" />
        <p className="aside small">Drag to look around. This is only a look: it won’t move your map.</p>
      </dialog>
      <div className="toast" id="toast" role="status" hidden />
    </>
  )
}
