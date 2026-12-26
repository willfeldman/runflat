const escape = (s) => String(s).replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A GPX track with elevation, for a watch or another running app. */
export function toGPX(route, name = 'Runflat route') {
  const points = route.profile.map(([, ele, lng, lat]) => `<trkpt lat="${lat}" lon="${lng}"><ele>${ele}</ele></trkpt>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Runflat" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>${escape(name)}</name><trkseg>
${points.join('\n')}
</trkseg></trk>
</gpx>
`;
}
