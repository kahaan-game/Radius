/* Site settings. Edit these, or let the deploy workflow write them. */
window.RadiusConfig = {
  /* Address of the score Worker, with no slash at the end, for example
     "https://radius-api.yourname.workers.dev". Leave empty to play without
     percentiles (scores still save on the device). */
  apiBase: '',
  /* "survey" (survey sheet) or "chart" (navigator's chart). A visitor can
     also add ?theme=chart to the address to try the other one. */
  theme: 'survey',
  /* Address shown on the share card and in shared text. */
  shareUrl: '',
  /* Shown as a ribbon when the data is a local sample, not the real gazetteer. */
  demo: false
};
