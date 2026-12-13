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

  /* Radius: points for a pick with `rank` reference cities (100,000+ people)
     closer to the target than it. None closer: 100. Eight closer: 50.
     100 or more: 0. Must match points() in pipeline/geo.py. */
  var HALF_RANK = 8, LAST_RANK = 100;
  function points(rank) {
    if (rank >= LAST_RANK) return 0;
    return Math.round(100 / (1 + Math.pow(rank / HALF_RANK, 1.5)));
  }
  /* Relay: points for one hop. Fewer than 10 closer: 10. 10 to 24: 5.
     25 or more ends the run. Must match hop() in pipeline/geo.py. */
  function hop(rank) { return rank < 10 ? 10 : rank < 25 ? 5 : 0; }

  /* Must match norm_name() in pipeline/build.py. */
  var SPECIAL = { 'ß': 'ss', 'ø': 'o', 'Ø': 'o', 'æ': 'ae', 'Æ': 'ae', 'œ': 'oe', 'Œ': 'oe', 'đ': 'd', 'Đ': 'd',
    'ł': 'l', 'Ł': 'l', 'ı': 'i', 'þ': 'th', 'ð': 'd', 'ħ': 'h' };
  function normName(s) {
    s = String(s).replace(/[ßøØæÆœŒđĐłŁıþðħ]/g, function (ch) { return SPECIAL[ch]; });
    s = s.normalize('NFKD').replace(/[̀-़ͯ]/g, '').toLowerCase();
    return s.replace(/[^a-z0-9ऀ-ॿ]/g, '');
  }

  window.RadiusGeo = { dist: dist, project: project, points: points, hop: hop, normName: normName, R: R, HALF_RANK: HALF_RANK, LAST_RANK: LAST_RANK };
})();
