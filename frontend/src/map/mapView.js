import 'ol/ol.css';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import TileLayer from 'ol/layer/Tile.js';
import TileImage from 'ol/source/TileImage.js';
import TileGrid from 'ol/tilegrid/TileGrid.js';
import ImageLayer from 'ol/layer/Image.js';
import ImageWMS from 'ol/source/ImageWMS.js';
import { Fill, Stroke, Style } from 'ol/style.js';
import GeoJSON from 'ol/format/GeoJSON.js';
import ScaleLine from 'ol/control/ScaleLine.js';
import { defaults as defaultInteractions } from 'ol/interaction/defaults.js';
import { getRenderPixel } from 'ol/render.js';
import { api } from '../api.js';
import { UTM, utmProjection } from './projection.js';
import * as S from './styles.js';

// Maßstab 1:100.000 bei ~0,28 mm Pixelgröße (OGC) → ca. 28 m/Pixel
const RES_1_100000 = 28;

/** Fachliche Ebenen (zuschaltbar), Reihenfolge = Zeichenreihenfolge. */
export const OVERLAYS = [
  { id: 'regbez', label: 'Grenzen der Regierungsbezirke', sub: 'Amtliche Verwaltungsgrenzen', on: true },
  { id: 'kreis', label: 'Kreisgrenzen', sub: 'Kreise und kreisfreie Städte', on: false },
  { id: 'plz2', label: 'PLZ-Gebiete (2-stellig)', sub: 'Leitregionen', on: false },
  { id: 'plz5', label: 'PLZ-Gebiete (5-stellig)', sub: 'Sichtbar ab Maßstab 1:100.000', on: false, maxResolution: RES_1_100000 },
  { id: 'flood', label: 'Hochwassergefahrenkarten', sub: 'HQhäufig, HQ100, HQextrem (LANUK NRW)', on: false, service: true },
  { id: 'warn', label: 'Live-Warnungen', sub: 'MoWaS und DWD', on: true, service: true },
];

const warnStyle = new Style({ fill: new Fill({ color: 'rgba(234,120,20,.2)' }), stroke: new Stroke({ color: '#E07812', width: 1.5, lineDash: [6, 4] }) });

/**
 * @param fitPadding feste Ränder [oben, rechts, unten, links] für „ganz NRW“
 * @param panel Funktion, die das feste Bedienfeld liefert (Seitenleiste) – sein Platz wird beim Einpassen ausgespart
 */
export async function createMap(target, cfg, { onScale, fitPadding, panel } = {}) {
  const projection = utmProjection(cfg.grid.extent);
  const geojson = new GeoJSON({ dataProjection: 'EPSG:4326', featureProjection: UTM });
  const loaded = new Set(cfg.boundaries.map((b) => b.level));
  const boundaryCache = {};

  const vector = (level, style, opts = {}) => {
    const source = new VectorSource({
      loader: async (extent, res, proj, success, failure) => {
        try {
          const fc = await api('GET', `/boundaries/${level}`);
          const feats = geojson.readFeatures(fc);
          source.addFeatures(feats);
          success(feats);
        } catch { failure(); }
      },
    });
    return new VectorLayer({ source, style, declutter: opts.declutter ?? false, updateWhileInteracting: false, ...opts });
  };

  let c = S.themeColors();
  const layers = {
    landFill: vector('land', S.landFillStyle(c), { zIndex: 1 }),
    politisch: vector('regbez', S.politicalStyle(c), { zIndex: 2 }),
    topografisch: null,
    regbez: vector('regbez', S.regbezStyle(c), { zIndex: 20, declutter: true }),
    kreis: vector('kreis', S.kreisStyle(c), { zIndex: 19, declutter: true, visible: false }),
    plz2: vector('plz2', S.plz2Style(c), { zIndex: 18, declutter: true, visible: false }),
    plz5: vector('plz5', S.plz5Style(c), { zIndex: 17, declutter: true, visible: false, maxResolution: RES_1_100000 }),
    land: vector('land', S.landStyle(c), { zIndex: 30 }),
  };

  layers.warn = new VectorLayer({ source: new VectorSource(), style: warnStyle, zIndex: 25 });
  if (cfg.overlays?.flood) {
    layers.flood = new ImageLayer({
      zIndex: 15, visible: false, opacity: 0.75,
      source: new ImageWMS({
        url: '/api/wms/hochwasser', params: {}, projection, ratio: 1.2,
        imageLoadFunction: (image, src) => {
          const u = new URL(src, location.href);
          image.getImage().src = `/api/wms/hochwasser?bbox=${u.searchParams.get('BBOX')}&width=${u.searchParams.get('WIDTH')}&height=${u.searchParams.get('HEIGHT')}`;
        },
      }),
    });
  }
  const topo = cfg.basemaps.find((b) => b.id === 'topografisch' && b.type === 'tiles');
  if (topo) {
    const g = cfg.grid;
    layers.topografisch = new TileLayer({
      zIndex: 3,
      visible: false,
      source: new TileImage({
        projection,
        tileGrid: new TileGrid({ origin: g.origin, resolutions: g.resolutions, tileSize: g.tile_size, extent: g.extent }),
        tileUrlFunction: (tc) => `/api/tiles/topografisch/${tc[0]}/${tc[1]}/${tc[2]}.png`,
        transition: 0,
      }),
    });
  }

  // Ebenen, deren Daten über NRW hinausreichen (Warngebiete, Hochwasser-WMS, PLZ), an der Landesgrenze abschneiden
  const clipCache = { res: null, rings: null };
  const landRings = (res) => {
    if (clipCache.res === res && clipCache.rings) return clipCache.rings;
    const feats = layers.land.getSource().getFeatures();
    if (!feats.length) return null;
    const rings = [];
    for (const f of feats) {
      const g = f.getGeometry()?.simplify(res * 0.5);
      if (!g) continue;
      const polys = g.getType() === 'Polygon' ? [g.getCoordinates()] : g.getType() === 'MultiPolygon' ? g.getCoordinates() : [];
      for (const poly of polys) rings.push(...poly);
    }
    Object.assign(clipCache, { res, rings });
    return rings;
  };
  const clipToNrw = (layer) => {
    if (!layer) return;
    let clipped = false;
    layer.on('prerender', (e) => {
      const rings = landRings(e.frameState.viewState.resolution);
      clipped = Boolean(rings);
      if (!rings) return; // Landesgrenze noch nicht geladen → ungeschnitten zeichnen
      const ctx = e.context;
      ctx.save();
      ctx.beginPath();
      for (const ring of rings) {
        ring.forEach((coord, i) => {
          const [x, y] = getRenderPixel(e, map.getPixelFromCoordinate(coord));
          i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        });
        ctx.closePath();
      }
      ctx.clip('evenodd');
    });
    layer.on('postrender', (e) => { if (clipped) e.context.restore(); clipped = false; });
  };
  layers.land.getSource().on('featuresloadend', () => { clipCache.rings = null; map?.render(); });

  const view = new View({
    projection,
    extent: cfg.viewExtent,
    // nur die Kartenmitte begrenzen: sonst schiebt die Ansicht NRW unter das Bedienfeld zurück,
    // sobald links Platz für das Menü freigehalten werden soll
    constrainOnlyCenter: true,
    showFullExtent: true,
    resolutions: [...cfg.grid.resolutions, 0.286102294921875, 0.1430511474609375],
    constrainResolution: false,
  });

  const scale = new ScaleLine({ units: 'metric', bar: false, minWidth: 90 });
  const map = new Map({
    target,
    layers: Object.values(layers).filter(Boolean),
    view,
    controls: [scale],
    interactions: defaultInteractions({ altShiftDragRotate: false, pinchRotate: false }),
  });

  /** Freizuhaltende Ränder: feste Werte plus der tatsächliche Platz des Bedienfelds (Breite, mobil oben). */
  const padding = (extra = 0) => {
    const p = [...(fitPadding || [24, 96, 24, 24])];
    const el = panel?.();
    const t = target.getBoundingClientRect();
    const r = el?.getBoundingClientRect();
    if (r && r.width && r.height && t.width && t.height) {
      if (r.height > t.height * 0.6) p[3] = Math.max(p[3], Math.round(r.right - t.left) + 24); // Seitenleiste links
      else if (r.width > t.width * 0.6) p[0] = Math.max(p[0], Math.round(r.bottom - t.top) + 16); // mobil: Feld oben
    }
    // bei sehr schmalen Fenstern nicht mehr Rand als Karte
    if (p[1] + p[3] > t.width * 0.7) { p[1] = 16; p[3] = Math.min(p[3], Math.round(t.width * 0.5)); }
    if (p[0] + p[2] > t.height * 0.7) { p[2] = 16; p[0] = Math.min(p[0], Math.round(t.height * 0.5)); }
    return p.map((v) => v + extra);
  };
  let autoFit = true; // solange niemand verschoben/gezoomt hat, bei Größenänderung neu einpassen
  const fitNrw = (duration = 0) => {
    const size = map.getSize();
    if (!size) return;
    autoFit = true;
    view.fit([280000, 5570000, 540000, 5830000], { padding: padding(), duration });
  };
  const userMoved = () => { autoFit = false; };
  map.on('pointerdrag', userMoved);
  target.addEventListener('wheel', userMoved, { passive: true });
  let resizeTimer;
  const refit = () => {
    if (!autoFit) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => autoFit && fitNrw(), 120);
  };
  map.on('change:size', refit);
  // Das Bedienfeld entsteht erst nach der Karte und ändert seine Größe (mobil, Filter auf/zu)
  let panelObserver;
  requestAnimationFrame(() => {
    const el = panel?.();
    if (el && typeof ResizeObserver !== 'undefined') (panelObserver = new ResizeObserver(refit)).observe(el);
    if (autoFit) fitNrw();
  });
  for (const id of ['warn', 'flood', 'plz2', 'plz5']) clipToNrw(layers[id]);
  fitNrw();
  map.on('moveend', () => onScale?.(view.getResolution()));

  return {
    map,
    view,
    loaded,
    fitNrw,
    padding,
    zoomBy: (d) => { autoFit = false; view.animate({ zoom: view.getZoom() + d, duration: 200 }); },
    setBasemap(id) {
      layers.politisch.setVisible(id === 'politisch');
      layers.topografisch?.setVisible(id === 'topografisch');
    },
    setOverlay(id, on) { layers[id]?.setVisible(on); },
    /** Warngebiete (GeoJSON WGS84) anzeigen */
    setWarnings(list) {
      const src = layers.warn.getSource();
      src.clear();
      src.addFeatures((list || []).filter((w) => w.geometry).map((w) => { const f = geojson.readFeature({ type: 'Feature', geometry: w.geometry, properties: { title: w.title } }); f.setId(w.id); return f; }));
    },
    /** Nach Themewechsel neu einfärben (Canvas kennt keine CSS-Variablen). */
    restyle() {
      c = S.themeColors();
      layers.landFill.setStyle(S.landFillStyle(c));
      layers.politisch.setStyle(S.politicalStyle(c));
      layers.regbez.setStyle(S.regbezStyle(c));
      layers.kreis.setStyle(S.kreisStyle(c));
      layers.plz2.setStyle(S.plz2Style(c));
      layers.plz5.setStyle(S.plz5Style(c));
      layers.land.setStyle(S.landStyle(c));
    },
    async zoomToBoundary(level, code) {
      boundaryCache[level] ??= api('GET', `/boundaries/${level}`).then((fc) => geojson.readFeatures(fc));
      const f = (await boundaryCache[level]).find((x) => x.get('code') === code);
      if (f) { autoFit = false; view.fit(f.getGeometry().getExtent(), { padding: padding(24), duration: 300 }); }
    },
    destroy() { panelObserver?.disconnect(); clearTimeout(resizeTimer); map.setTarget(null); },
  };
}
