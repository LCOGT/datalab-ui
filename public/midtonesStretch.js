// The midtones display stretch. It is intended to match the way smartstack thumbnails are generated in banzai.
//
// This file is shared by the worker and the page. The worker loads it with importScripts, so it can't be an ES module
// and has to be a plain script in public/ (hence the '../../../../public/midtonesStretch.js' imports in src/).
var MidtonesStretch = (() => {
  // target: display level of the sky, as a fraction of full scale
  // clip: how many noise sigmas black sits below the sky
  // white: percentile of the image that maps to white; 100 is the brightest pixel
  // whiteValue: a white point set by hand, in pixel values; overrides white when not null
  const DEFAULTS = Object.freeze({ target: 0.05, clip: 2.8, white: 100, whiteValue: null })
  const WHITE_PERCENTILES = [100, 99.999, 99.99, 99.9, 99.5, 99]
  // Slider limits for clip and target. Chosen to give useful room around the defaults; not physical limits.
  const CLIP_RANGE = Object.freeze([0.1, 8])
  const TARGET_RANGE = Object.freeze([0.01, 0.5])

  /** PixInsight midtones transfer function: maps 0 to 0, midtone to 0.5 and 1 to 1. */
  function mtf(midtone, x) {
    return (midtone - 1) * x / ((2 * midtone - 1) * x - midtone)
  }

  /**
   * Calculates the black point, white point and midtone for an image.
   * stats: the server's measurements of the image, { noise, max, whites }
   * sky: the sky background level, also measured by the server
   * settings: the user's choices, as in DEFAULTS
   */
  function stretchParams(stats, sky, settings) {
    const black = sky - settings.clip * stats.noise
    const white = settings.whiteValue != null ? settings.whiteValue
      : settings.white >= 100 ? stats.max : stats.whites[settings.white]
    const span = white - black
    const valid = stats.noise > 0 && span > 0
    const midtone = valid ? mtf(settings.target, (sky - black) / span) : 0.5
    return { sky, noise: stats.noise, black, white, span, midtone, valid }
  }

  /** Stretch raw pixel values to 8 bits. */
  function stretchToGray(data, params, out = new Uint8Array(data.length)) {
    if (!params.valid) { out.fill(0); return out }
    const { black, span, midtone } = params
    const a = midtone - 1, b = 2 * midtone - 1
    for (let i = 0; i < data.length; i++) {
      let x = (data[i] - black) / span
      x = x < 0 ? 0 : x > 1 ? 1 : x
      const y = a * x / (b * x - midtone)
      out[i] = y <= 0 ? 0 : y >= 1 ? 255 : Math.floor(y * 255)
    }
    return out
  }

  return { DEFAULTS, WHITE_PERCENTILES, CLIP_RANGE, TARGET_RANGE, mtf, stretchParams, stretchToGray }
})()

if (typeof module !== 'undefined') {
  module.exports = MidtonesStretch
}
