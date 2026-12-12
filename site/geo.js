/* Radius geometry. Same formulas as pipeline/geo.py, so the browser and the
   data build agree on every distance. */
(function () {
  var R = 6371.0088, RAD = Math.PI / 180;

  function dist(lat0, lon0, lat, lon) {
    var p0 = lat0 * RAD, p = lat * RAD, dl = (lon - lon0) * RAD;
    var c = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(dl);
    return R * Math.acos(Math.max(-1, Math.min(1, c)));
  }

  /* Azimuthal equidistant projection centred on the target, in km, y up. */
  function project(lat0, lon0, lat, lon) {
    var p0 = lat0 * RAD, p = lat * RAD, dl = (lon - lon0) * RAD;
    var cosc = Math.max(-1, Math.min(1, Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(dl)));
    var c = Math.acos(cosc), s = Math.sin(c);
    var k = c < 1e-9 ? 1 : c / s;
    return [R * k * Math.cos(p) * Math.sin(dl),
            R * k * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(dl))];
  }

  /* 100 points at or inside 2% of the cut-off, 0 at or past it, a cosine
     ease in between. */
  function points(d, cutoff) {
    var inner = 0.02 * cutoff;
    if (d <= inner) return 100;
    if (d >= cutoff) return 0;
    var t = (d - inner) / (cutoff - inner);
    return Math.round(50 * (1 + Math.cos(Math.PI * t)));
  }

  /* Must match norm_name() in pipeline/build.py. */
  var SPECIAL = { 'ß': 'ss', 'ø': 'o', 'Ø': 'o', 'æ': 'ae', 'Æ': 'ae', 'œ': 'oe', 'Œ': 'oe', 'đ': 'd', 'Đ': 'd',
    'ł': 'l', 'Ł': 'l', 'ı': 'i', 'þ': 'th', 'ð': 'd', 'ħ': 'h' };
  function normName(s) {
    s = String(s).replace(/[ßøØæÆœŒđĐłŁıþðħ]/g, function (ch) { return SPECIAL[ch]; });
    s = s.normalize('NFKD').replace(/[̀-़ͯ]/g, '').toLowerCase();
    return s.replace(/[^a-z0-9ऀ-ॿ]/g, '');
  }

  window.RadiusGeo = { dist: dist, project: project, points: points, normName: normName, R: R };
})();
