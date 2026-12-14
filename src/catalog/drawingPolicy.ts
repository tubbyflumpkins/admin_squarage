// The Content-Security-Policy of a labs drawing (a preset's file, a saved design's route): an SVG from labs that,
// as an image or opened on its own, may run nothing, load nothing, be framed by nothing, send no form and set no
// base. One string for both places that set it: the route's own header and next.config.ts (whose entry for those
// paths replaces the route's). No imports: next.config.ts loads this file as it is.
export const DRAWING_POLICY = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
