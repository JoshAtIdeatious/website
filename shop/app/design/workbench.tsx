// The builder's page: the sheet on its bench, and the panel of steps. It only sets the page out;
// public/map/builder.js finds everything here by its id and brings it to life.
const Seg = ({ group, options, className = '' }: { group: string; options: [string, string][]; className?: string }) => (
  <div className={`seg ${className}`} data-group={group}>{options.map(([v, name]) => <button key={v} type="button" data-v={v}>{name}</button>)}</div>
)
const Check = ({ path, children }: { path: string; children: React.ReactNode }) => <label><input type="checkbox" data-check={path} /> {children}</label>
const STEPS = [['place', 'Place'], ['look', 'Style'], ['trails', 'Trails'], ['marker', 'Marker'], ['title', 'Title']]
const Step = ({ id, children }: { id: string; children: React.ReactNode }) => <section role="tabpanel" id={`s-${id}`} aria-labelledby={`t-${id}`} hidden={id !== 'place'}>{children}</section>

export function Workbench() {
  return (
    <>
      <section className="bench" id="stage" aria-label="Your map">
        <div className="sheet" id="sheet">
          <div className="sheet__map" id="map" />
          <canvas className="sheet__over" id="over" aria-hidden="true" />
          <div className="sheet__busy" id="busy" role="status"><i />Loading map</div>
        </div>
        <div className="hint" id="hint" role="status" hidden>Tap the map to place the marker<button type="button" id="hint-cancel">Cancel</button></div>
        <div className="photo" id="photo" hidden>
          <button type="button" className="photo__open" id="change-photo" aria-expanded="false" aria-controls="photo-menu"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2.500 8 12 13l9.500-5zM2.500 12.500l9.500 5 9.500-5M2.500 16.500l9.500 5 9.500-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /></svg><span>Change photo</span></button>
          <div className="photo__menu" id="photo-menu" hidden>
            <div className="photo__list" id="photos" role="group" aria-label="Photo" />
            <p className="small" id="soft" hidden>This photo will look soft in print at this zoom. Zoom out or choose an aerial photo.</p>
          </div>
        </div>
        <div className="tools">
          <button type="button" id="zoom-in" aria-label="Zoom in">+</button>
          <button type="button" id="zoom-out" aria-label="Zoom out">−</button>
          <button type="button" id="north" aria-label="Turn north up"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.500 16 12H8z" fill="#e08a55" /><path d="M12 21.500 8 12h8z" fill="#9fb0a5" /></svg></button>
        </div>
        <button type="button" className="closeup" id="closeup" aria-label="Close-up view"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 21-5.5-5.5M10.5 17.500a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM7.500 10.500h6M10.500 7.500v6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg><span>Close-up view</span></button>
        <p className="attrib">Map data © <a href="https://www.linz.govt.nz/products-services/data/licensing-and-using-data/attributing-linz-data" target="_blank" rel="noopener">LINZ CC BY 4.0</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a><span id="attrib-eox" hidden> · <a href="https://cloudless.eox.at" target="_blank" rel="noopener">Sentinel-2 cloudless 2016 by EOX</a></span></p>
        <div className="hanging" id="hanging" role="status" hidden><i />Preparing preview…</div>
      </section>

      <section className="panel" aria-label="Your choices">
        <header className="head">
          <h1>Design your own map</h1>
          <button type="button" className="link" id="restart">Start over</button>
        </header>
        <div className="steps" role="tablist" aria-label="Steps">
          {STEPS.map(([id, name]) => <button key={id} role="tab" type="button" id={`t-${id}`} aria-controls={`s-${id}`} aria-selected={id === 'place'}>{name}</button>)}
        </div>

        <div className="body">
          <Step id="place">
            <h2>Choose a place</h2>
            <div className="search">
              <label className="sr" htmlFor="q">Search for a town, peak, hut or trail</label>
              <input id="q" type="search" placeholder="Search towns, peaks, huts, trails" autoComplete="off" role="combobox" aria-expanded="false" aria-controls="results" aria-autocomplete="list" />
              <ul id="results" role="listbox" hidden />
            </div>
            <p className="aside">Drag and zoom the map to set the area.</p>
            <div className="turn">
              <label htmlFor="turn">Angle</label> <output id="turn-now" htmlFor="turn">North is up</output>
              <button type="button" className="link" id="north-up" hidden>Reset</button>
              <input id="turn" type="range" min={-180} max={180} step={1} defaultValue={0} />
            </div>
            <h3>Suggested places</h3>
            <div className="chips" id="regions" />
          </Step>

          <Step id="look">
            <h2>Style</h2>
            <div className="picks" data-group="look">
              {[['satellite', 'Satellite'], ['illustrated', 'Illustrated'], ['blank', 'Blank']].map(([v, name]) => <button key={v} type="button" data-v={v}><img src={`/map/looks/${v}.jpg`} alt="" />{name}</button>)}
            </div>
            <div id="tone" hidden>
              <h3>Background</h3>
              <Seg group="tone" options={[['light', 'Light'], ['dark', 'Dark']]} />
            </div>
            <h3>Shape</h3>
            <Seg group="shape" options={[['portrait', 'Portrait'], ['landscape', 'Landscape']]} />
          </Step>

          <Step id="trails">
            <h2>Trails</h2>
            <Seg group="trails.show" options={[['all', 'All'], ['walk', 'Walking'], ['bike', 'Biking'], ['none', 'None']]} />
            <div id="trail-style">
              <h3>Colour</h3>
              <div className="swatches" data-group="trails.colour" id="trail-colours" />
              <h3>Line width</h3>
              <Seg group="trails.weight" options={[['fine', 'Fine'], ['regular', 'Regular'], ['bold', 'Bold']]} />
              <h3>Outline</h3>
              <Seg group="trails.outline" options={[['standard', 'Standard'], ['white', 'White'], ['black', 'Black']]} />
            </div>
            <h3>Also show</h3>
            <div className="checks">
              <Check path="show.fourwd">4WD access</Check>
              <Check path="trails.names">Trail names</Check>
              <Check path="show.places">Place names</Check>
              <Check path="show.peaks">Peaks</Check>
              <Check path="show.huts">Huts</Check>
              <Check path="show.roads">Roads</Check>
              <Check path="show.contours">Contours <small id="contour-note" hidden>closer zoom only</small></Check>
            </div>
          </Step>

          <Step id="marker">
            <h2>Marker</h2>
            <p className="aside">Mark one location with a large marker.</p>
            <div className="pair marker-buttons">
              <button type="button" className="btn" id="place-marker">Place marker</button>
              <button type="button" className="btn" id="remove-marker" hidden>Remove</button>
            </div>
          </Step>

          <Step id="title">
            <h2>Title</h2>
            <p className="aside">Printed small in the top left corner. Leave blank for no title.</p>
            <label className="field">Title <input id="title" type="text" maxLength={40} /></label>
            <label className="field">Subtitle <input id="subtitle" type="text" maxLength={80} /></label>
            <div id="lettering" hidden>
              <h3>Font</h3>
              <div className="seg fonts" data-group="font">
                <button type="button" data-v="classic" style={{ fontFamily: 'Libre Caslon Text' }}>Trail</button>
                <button type="button" data-v="bold" style={{ fontFamily: 'Barlow Condensed' }}>TRAIL</button>
                <button type="button" data-v="hand" style={{ fontFamily: 'Caveat' }}>Trail</button>
              </div>
            </div>
            <div className="checks"><Check path="key">Show trail key</Check></div>
          </Step>
        </div>

        <footer className="foot">
          <button type="button" className="btn" id="back" hidden>Back</button>
          <button type="button" className="btn primary" id="next">Next: style</button>
        </footer>
      </section>

      <dialog id="close-dlg" aria-labelledby="close-h">
        <header><h2 id="close-h">Close-up, about actual size on A1</h2><button type="button" className="link" id="close-x">Close</button></header>
        <div className="close-map" id="close-map" />
        <p className="aside small">Drag to look around. This doesn’t change your design.</p>
      </dialog>
      <div className="toast" id="toast" role="status" hidden />
    </>
  )
}
