import { describe, it, expect } from 'vitest';
import { parseCsv, detectDelimiter, decodeText, guessMapping, buildRows, classify, commitPayload, facilityKey, parseNumber, exportTable, errorReport, detectHeader, parseYesNo } from '../src/import/core.js';

const categories = [{ id: 1, name: 'Hochschulen' }, { id: 2, name: 'Universitätskliniken' }];
const scenarios = [{ id: 10, name: 'Hochwasser' }, { id: 11, name: 'Stromausfall' }];
const ctx = { categories, scenarios };

describe('CSV lesen', () => {
  it('erkennt Trennzeichen und Anführungszeichen', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('"a,1";b\tc\td')).toBe('\t');
    expect(parseCsv('Name;Hinweis\r\n"Uni ""Nord""";"Zeile1\nZeile2"\r\n\r\nB;x')).toEqual([['Name', 'Hinweis'], ['Uni "Nord"', 'Zeile1\nZeile2'], ['B', 'x']]);
  });

  it('dekodiert UTF-8 mit BOM und fällt auf Windows-1252 zurück', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x53, 0x74, 0x72, 0x61, 0xc3, 0x9f, 0x65]))).toBe('Straße');
    expect(decodeText(new Uint8Array([0x53, 0x74, 0x72, 0x61, 0xdf, 0x65]))).toBe('Straße');
  });

  it('liest deutsche Zahlen', () => {
    expect(parseNumber('51,2345')).toBe(51.2345);
    expect(parseNumber('5.683.120,5')).toBe(5683120.5);
    expect(parseNumber('6.401')).toBe(6.401);
    expect(parseNumber('345.678,5')).toBe(345678.5);
    expect(parseNumber('')).toBeNull();
    expect(parseNumber('abc')).toBeNaN();
  });
});

describe('Spaltenzuordnung', () => {
  it('ordnet typische Überschriften zu', () => {
    const m = guessMapping(['Bezeichnung', 'Art', 'Straße', 'Hausnr.', 'PLZ', 'Ort', 'Breite', 'Länge', 'Gefährdet bei', 'E-Mail', 'Bemerkung']);
    expect(m).toMatchObject({ name: 0, category: 1, street: 2, houseNumber: 3, zip: 4, city: 5, lat: 6, lon: 7, hazards: 8, contactEmail: 9, note: 10, id: null });
  });

  it('liest eine eigene Exportdatei wieder ein', () => {
    const t = exportTable([], { categories, scenarios });
    const m = guessMapping(t.header, scenarios);
    expect(m).toMatchObject({ department: 0, category: 1, subcategory: 2, name: 3, street: 4, zip: 5, city: 6, url: 7, id: t.header.indexOf('ID'), lat: t.header.indexOf('Breitengrad') });
    expect(m.hazardCols).toEqual({ 10: 8, 11: 9 });
  });
});

describe('Zeilen prüfen und Dubletten', () => {
  const header = ['Name', 'Kategorie', 'Straße', 'PLZ', 'Ort', 'Breite', 'Länge', 'Szenarien', 'E-Mail'];
  const m = guessMapping(header);

  it('prüft Pflichtfelder, Kategorie, Szenarien, PLZ, E-Mail und NRW-Lage', () => {
    const rows = buildRows([
      ['Hochschule A', 'hochschulen', 'Weg 1', '40210', 'Düsseldorf', '51,22', '6,78', 'Hochwasser; Stromausfall', 'a@b.de'],
      ['', 'Mensa', 'Weg 1', '402', 'D', 'x', '6', 'Erdbeben', 'kein-mail'],
      ['Klinik', 'Universitätskliniken', '', '', 'München', '48.1', '11.5', '', ''],
      ['Archiv', '1', '', '', 'Köln', '6.95', '50.94', '', ''],
      ['Ohne Ort', 'Hochschulen', 'Hauptstr. 1', '', 'Bonn', '', '', '', ''],
    ], m, ctx);
    expect(rows[0].errors).toEqual({});
    expect(rows[0].data).toMatchObject({ categoryId: 1, hazards: [10, 11], location: { lon: 6.78, lat: 51.22 } });
    expect(Object.keys(rows[1].errors).sort()).toEqual(['category', 'city', 'contactEmail', 'hazards', 'location', 'name', 'zip']);
    expect(rows[2].errors.location).toMatch(/außerhalb/);
    expect(rows[3].data.location).toEqual({ lon: 6.95, lat: 50.94 });
    expect(rows[3].warnings[0]).toMatch(/vertauscht/);
    expect(rows[4].needsGeocode).toBe(true);
    expect(rows.map((r) => r.row)).toEqual([2, 3, 4, 5, 6]);
  });

  it('erkennt Dubletten gegen den Bestand und in der Datei', () => {
    const existing = [
      { id: 7, name: 'Uni-Klinik Nord', externalId: null, address: { street: 'Haupt-Str. 5', zip: '48149' }, location: { lon: 7.6, lat: 51.96 } },
      { id: 8, name: 'Archiv Süd', externalId: 'A-1', address: { street: 'X', zip: '50667' }, location: { lon: 6.95, lat: 50.94 } },
      { id: 9, name: 'Forschungszentrum', externalId: null, address: { street: 'Wilhelm-Johnen-Straße', zip: '52428' }, location: { lon: 6.4, lat: 50.905 } },
    ];
    const hdr = ['ID', 'Externe ID', 'Name', 'Kategorie', 'Straße', 'PLZ', 'Ort', 'Breitengrad', 'Längengrad'];
    const rows = classify(buildRows([
      ['', '', 'uniklinik nord', 'Hochschulen', 'Hauptstraße 5', '48149', 'Münster', '51.96', '7.6'],
      ['', 'A-1', 'Anderer Name', 'Hochschulen', '', '', 'Köln', '50.95', '6.9'],
      ['', '', 'Forschungszentrum', 'Hochschulen', '', '', 'Jülich', '50.9055', '6.401'],
      ['9', '', 'Forschungszentrum Jülich', 'Hochschulen', '', '', 'Jülich', '50.9', '6.4'],
      ['', '', 'Neu', 'Hochschulen', '', '', 'Bonn', '50.7', '7.1'],
      ['', '', 'neu', 'Hochschulen', '', '', 'Bonn', '50.8', '7.2'],
      ['99', '', 'Fehlt', 'Hochschulen', '', '', 'Bonn', '50.8', '7.2'],
    ], guessMapping(hdr), ctx), existing);
    expect(rows.map((r) => r.status)).toEqual(['duplicate', 'duplicate', 'duplicate', 'duplicate', 'new', 'error', 'error']);
    expect(rows.map((r) => r.match?.facility.id ?? null)).toEqual([7, 8, 9, 9, null, null, null]);
    expect(rows[2].match.reason).toMatch(/m entfernt/);
    expect(rows[5].errors._).toMatch(/Zeile 6/);
    expect(rows[6].errors.id).toMatch(/#99/);

    const skip = commitPayload(rows, 'skip', 'x.csv');
    expect(skip.rows.map((r) => r.action)).toEqual(['create']);
    const upd = commitPayload(rows, 'update', 'x.csv');
    expect(upd.rows.filter((r) => r.action === 'update').map((r) => r.id)).toEqual([7, 8, 9, 9]);
    expect(upd.rows[0].data).toEqual({ name: 'uniklinik nord', categoryId: 1, street: 'Hauptstraße 5', zip: '48149', city: 'Münster', location: { lon: 7.6, lat: 51.96 }, hazards: [] });
  });

  it('erkennt Stammdaten auch über eindeutige Namensteile', () => {
    const c = { categories: [{ id: 4, name: 'Archive (inkl. Landesarchiv)' }, { id: 5, name: 'Forschung Nord' }, { id: 6, name: 'Forschung Süd' }], scenarios: [{ id: 1, name: 'Langanhaltender Stromausfall' }] };
    const [a, b] = buildRows([['A', 'archive', 'Köln', 'stromausfall', '50.9', '6.9'], ['B', 'Forschung', 'Köln', '', '50.9', '6.9']], guessMapping(['Name', 'Kategorie', 'Ort', 'Szenarien', 'Breite', 'Länge']), c);
    expect(a.data).toMatchObject({ categoryId: 4, hazards: [1] });
    expect(a.warnings).toHaveLength(2);
    expect(b.errors.category).toMatch(/Unbekannte/);
  });

  it('Normalisierung wie im Backend', () => {
    expect(facilityKey('Hochschule Testhausen', '40210', 'Musterstraße 1')).toBe('hochschuletesthausen|40210|musterstrasse1');
    expect(facilityKey('Uni-Klinik  Nord', null, 'Haupt-Str. 5')).toBe(facilityKey('uniklinik nord', '', 'Hauptstraße 5'));
  });

  it('Fehlerbericht enthält Zeile, Meldung und Originalwerte', () => {
    const table = [['', 'Hochschulen', '', '', 'Bonn', '50.7', '7.1', '', '']];
    const rows = classify(buildRows(table, m, ctx), []);
    const rep = errorReport(rows, header, table);
    expect(rep.header.slice(0, 3)).toEqual(['Zeile', 'Fehler', 'Name']);
    expect(rep.rows[0][0]).toBe(2);
    expect(rep.rows[0][1]).toMatch(/^Name: Pflichtfeld/);
    expect(rep.rows[0][6]).toBe('Bonn');
  });
});

describe('Export', () => {
  it('Erfassungsformat: Gruppen, ja/nein je Szenario, Namen statt IDs', () => {
    const t = exportTable([{ id: 3, name: 'A', categoryId: 2, department: 'Abteilung_1', subcategory: 'Uni', url: 'https://a.de', address: { street: 'S', zip: '1', city: 'C' }, location: { lon: 7, lat: 51 }, hazards: [11], contact: { person: 'P' }, admin: { kreis: '05111' }, source: 'import' }],
      { categories, scenarios, areaName: (c, l) => (l === 'kreis' && c ? 'Düsseldorf' : '') });
    expect(t.header.slice(0, 10)).toEqual(['Abteilung', 'Kategorie', 'Unterkategorie', 'Einrichtung', 'Strasse', 'Postleitzahl', 'Ort', 'URL', 'Hochwasser', 'Stromausfall']);
    expect(t.groups.slice(7, 11)).toEqual(['', 'betroffen bei Krisenszenario', 'betroffen bei Krisenszenario', 'Notfallkontakt']);
    expect(t.rows[0].slice(0, 11)).toEqual(['Abteilung_1', 'Universitätskliniken', 'Uni', 'A', 'S', '1', 'C', 'https://a.de', 'nein', 'ja', 'P']);
    expect(t.rows[0][t.header.indexOf('Kreis')]).toBe('Düsseldorf');
    expect(t.rows[0][t.header.indexOf('ID')]).toBe(3);
    expect(t.rows[0]).toHaveLength(t.header.length);
  });
});

describe('Erfassungsliste des Ministeriums (zweizeilige Überschrift, ja/nein je Szenario)', () => {
  // Aufbau wie die gelieferte Excel-Datei; verbundene Zellen liefern ihren Wert nur in der ersten Zelle
  const scen = [{ id: 1, name: 'Hochwasser' }, { id: 2, name: 'Starkregen' }, { id: 3, name: 'Waldbrand' }, { id: 4, name: 'Sturm' },
    { id: 5, name: 'Langanhaltender Stromausfall' }, { id: 6, name: 'Gefahrstoffunfall' }, { id: 7, name: 'Cyberangriff' }, { id: 8, name: 'Epidemische Lage (Pandemie)' }];
  const cats = [{ id: 1, name: 'Hochschulen' }, { id: 9, name: 'Studierendenwerk' }];
  const rows = [
    ['Abteilung', 'Kategorie', 'Unterkategorie', 'Einrichtung', 'Strasse', 'Postleitzahl', 'Ort', 'URL', 'beroffen bei Krisenszenario', '', '', '', '', '', '', '', 'Notfallkontakt', '', '', '', 'Hinweis/Anmerkung zum Datensatz'],
    ['', '', '', '', '', '', '', '', 'Hochwasser', 'Starkregen', 'Waldbrand', 'Sturm', 'längerer\nStromausfall (Black-out)', 'Gefahrstoff-\nunfall', 'Cyberangriff/\ngrößere IT-Störung', 'epidem. Lage\n(Pandemie)', 'Ansprechperson', 'Funktion', 'Telefon', 'E-Mail', ''],
    ['Abteilung_Z', 'Sonstige', 'Ministerium', 'Ministerium für Kultur und Wissenschaft des Landes Nordrhein-Westfalen (MKW NRW)', 'Völklinger Straße 49', 40221, 'Düsseldorf', 'https://www.mkw.nrw/', 'ja', 'ja', 'nein', 'ja', 'ja', 'ja', 'ja', 'ja', '', '', '', '', ''],
    ['Abteilung_1', 'Studierendenwerk', '', 'Studierendenwerk Aachen AöR', 'Pontwall 3', 52062, 'Aachen', 'https://www.studierendenwerk-aachen.de/de/', 'ja', 'ja', 'ja', 'ja', 'ja', 'ja', 'ja', 'ja', 'Herr Sebastian Muster', 'Geschäftsführer', '02418093100', 'l@stw.rwth-aachen.de', 'Standort umfasst mehrere \nLiegenschaften'],
  ];

  it('erkennt die zweizeilige Überschrift samt Gruppen', () => {
    const hd = detectHeader(rows);
    expect(hd.headerRows).toBe(2);
    expect(hd.firstDataRow).toBe(3);
    expect(hd.headers[3]).toBe('Einrichtung');
    expect(hd.headers[8]).toBe('Hochwasser');
    expect(hd.groups[8]).toBe('beroffen bei Krisenszenario');
    expect(hd.groups[18]).toBe('Notfallkontakt');
    expect(hd.headers[20]).toBe('Hinweis/Anmerkung zum Datensatz');
    // einzeilige Datei bleibt einzeilig
    expect(detectHeader([['Name', 'Ort'], ['A', 'Bonn'], ['B', 'Köln']]).headerRows).toBe(1);
  });

  it('ordnet alle Spalten zu – auch abweichend benannte Szenarien', () => {
    const hd = detectHeader(rows);
    const m = guessMapping(hd.headers, scen);
    expect(m).toMatchObject({ department: 0, category: 1, subcategory: 2, name: 3, street: 4, zip: 5, city: 6, url: 7, contactPerson: 16, contactFunction: 17, contactPhone: 18, contactEmail: 19, note: 20 });
    expect(m.hazardCols).toEqual({ 1: 8, 2: 9, 3: 10, 4: 11, 5: 12, 6: 13, 7: 14, 8: 15 });
  });

  it('liest Zeilen, ja/nein, neue Felder; unbekannte Kategorie wird gemeldet', () => {
    const hd = detectHeader(rows);
    const m = guessMapping(hd.headers, scen);
    const [mkw, stw] = buildRows(rows.slice(2), m, { categories: cats, scenarios: scen }, hd.firstDataRow);
    expect(mkw.row).toBe(3);
    expect(mkw.data.hazards).toEqual([1, 2, 4, 5, 6, 7, 8]);
    expect(mkw.errors.category).toMatch(/Sonstige/);
    expect(mkw.data.unknownCategory).toBe('Sonstige');
    expect(mkw.needsGeocode).toBe(true);
    expect(stw.errors).toEqual({});
    expect(stw.data).toMatchObject({ categoryId: 9, department: 'Abteilung_1', subcategory: '', zip: '52062', url: 'https://www.studierendenwerk-aachen.de/de/', contactPhone: '02418093100' });
    expect(stw.data.hazards).toHaveLength(8);
    expect(stw.data.note).toContain('mehrere');
  });

  it('ja/nein-Werte', () => {
    expect([parseYesNo('ja'), parseYesNo('X'), parseYesNo(1), parseYesNo('nein'), parseYesNo(''), parseYesNo('vielleicht')]).toEqual([true, true, true, false, false, null]);
  });

  it('Webseite: www. wird ergänzt, ungültige gemeldet', () => {
    const m = guessMapping(['Name', 'Kategorie', 'Ort', 'URL'], []);
    const [a, b] = buildRows([['A', 'Hochschulen', 'Bonn', 'www.a.de'], ['B', 'Hochschulen', 'Bonn', 'javascript:x']], m, { categories: cats, scenarios: [] });
    expect(a.data.url).toBe('https://www.a.de');
    expect(b.errors.url).toBeTruthy();
  });
});
