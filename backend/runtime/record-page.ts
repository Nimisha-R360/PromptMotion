// Everything recording mode (VideoSpec.record) adds to a page, bundled into runtime-dist/pm-record.js and inlined
// before every other script: the frame clock first (nothing may read the time before it's in place), then the
// frame-by-frame video decoder.
import "./clock";
import "./record-film";
